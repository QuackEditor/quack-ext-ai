import { assert, editor, provideHints, run, test } from "quack/test"
import type { FakeWebView } from "quack/test"
import type { State } from "./shared"

const readOnly = { sandboxPolicy: { type: "readOnly" }, approvalPolicy: "on-request", approvalsReviewer: "user" }

async function snapshot(page: FakeWebView) {
  // Rendering is coalesced on a short timer.
  await new Promise<void>(resolve => setTimeout(resolve, 80))
  return page.messages.at(-1) as State
}

async function startChat() {
  await run("chat")
  const page = editor.webView("chat")!
  assert.equal(page.program, "codex")
  await page.output({ id: 1, result: { userAgent: "test" } })
  assert.equal(page.input.slice(1), [
    { method: "initialized" },
    { method: "thread/start", id: 2, params: { approvalsReviewer: "user", approvalPolicy: "on-request", sandbox: "read-only", ephemeral: true } },
  ])
  await page.output({ id: 2, result: { thread: { id: "thread" }, model: "test", cwd: "/work/demo", sandbox: { type: "readOnly" } } })
  assert.equal(page.input[3], { id: 3, method: "model/list", params: {} })
  return page
}

test("a move in the middle of a response keeps the draft context, thread and process", async () => {
  const page = await startChat()
  editor.setDocument("test.txt", "one two", {
    selection: { start: { line: 0, character: 4 }, end: { line: 0, character: 7 } },
  })
  await page.postMessage({ type: "attach" })
  assert.equal(page.input.length, 4)
  await page.postMessage({ type: "send", text: "Explain" })
  assert.equal(page.input[4], { id: 4, method: "turn/start", params: {
    ...readOnly, threadId: "thread", input: [{ type: "text", text: "Explain\n\nSelected text:\ntwo", text_elements: [] }],
  } })
  await page.output({ id: 4, result: { turn: { id: "turn" } } })
  const delta = (delta: string) => page.output({
    method: "item/agentMessage/delta", params: { threadId: "thread", turnId: "turn", itemId: "answer", delta },
  })
  await delta("part ")
  await run("chatTab")
  assert.equal(page.location, "tab")
  await delta("two")
  assert.equal((await snapshot(page)).lines.at(-1)?.text, "part two")
  await run("chat")
  assert.equal(page.location, "right")
  assert.ok(page === editor.webView("chat"))
  await page.postMessage({ type: "stop" })
  assert.equal(page.input.length, 6)
  assert.equal(page.input[5], { id: 5, method: "turn/interrupt", params: { threadId: "thread", turnId: "turn" } })
  await page.output({ method: "turn/completed", params: { threadId: "thread", turn: { id: "turn", status: "interrupted" } } })
  assert.equal((await snapshot(page)).status, "ready")
  page.close()
  assert.equal(page.program, undefined)
})

test("project links open tabs during streaming and stay inside the project", async () => {
  const page = await startChat()
  await page.postMessage({ type: "send", text: "Review" })
  await page.output({ id: 4, result: { turn: { id: "t" } } })
  for (const href of [
    "./src/my%20file.ts#L12-L18", "/work/demo/src/chat.ts:7:2", "docs/../README.md",
    "../outside", "%2e%2e/outside", "/work/demo-other/file", "//example.org", "https://example.org",
    "file:///etc/passwd", "javascript:alert(1)", "%00", "%zz",
  ]) await page.postMessage({ type: "open", href })
  assert.equal(editor.opened, [
    { path: "src/my file.ts", position: { line: 11, character: 0 } },
    { path: "src/chat.ts", position: { line: 6, character: 1 } },
    { path: "README.md" },
  ])
  assert.equal((await snapshot(page)).status, "working")
})

test("approval is explicit, scoped and single use", async () => {
  const page = await startChat()
  await page.postMessage({ type: "send", text: "Review" })
  await page.output({ id: 4, result: { turn: { id: "t" } } })
  const request = { method: "item/commandExecution/requestApproval", id: 9,
    params: { threadId: "thread", turnId: "t", command: "git status" } }
  await page.output(request)
  await run("chatTab")
  assert.equal((await snapshot(page)).approval?.detail, "git status")
  await page.postMessage({ type: "decide", id: 8, allow: true })
  await page.postMessage({ method: "turn/start", params: {} })
  assert.equal(page.input.length, 5)
  await page.postMessage({ type: "decide", id: 9, allow: false })
  await page.postMessage({ type: "decide", id: 9, allow: true })
  assert.equal(page.input.slice(5), [{ id: 9, result: { decision: "decline" } }])
  await page.output({ ...request, id: 10, params: { ...request.params, threadId: "other" } })
  assert.equal(page.input.at(-1), { id: 10, result: { decision: "decline" } })
})

test("file approvals show the change and reject wider grants", async () => {
  const page = await startChat()
  await page.postMessage({ type: "send", text: "Suggest a fix" })
  await page.output({ id: 4, result: { turn: { id: "t" } } })
  const params = { threadId: "thread", turnId: "t", itemId: "patch" }
  await page.output({ method: "item/started", params: { ...params, item: {
    id: "patch", type: "fileChange", changes: [{ path: "test.txt", diff: "-old\n+new" }],
  } } })
  const method = "item/fileChange/requestApproval"
  await page.output({ method, id: "grant", params: { ...params, grantRoot: "/tmp" } })
  assert.equal(page.input.at(-1), { id: "grant", result: { decision: "decline" } })
  await page.output({ method, id: "once", params })
  assert.equal((await snapshot(page)).approval?.detail, "test.txt\n-old\n+new")
  await page.postMessage({ type: "decide", id: "once", allow: true })
  assert.equal(page.input.at(-1), { id: "once", result: { decision: "accept" } })
})

test("completion does not start Codex or share drafts with a live chat", async () => {
  editor.signIn("deepseek", { name: "DeepSeek", server: "api.deepseek.com" })
  const pos = { line: 0, character: 5 }
  editor.setDocument("tabs.go", "a.tab", { selection: { start: pos, end: pos } })
  const respond = () => editor.respond("POST", "https://api.deepseek.com/beta/completions", {
    body: { choices: [{ text: "Row()", finish_reason: "stop" }] },
  })
  respond()
  assert.equal(await provideHints("go"), [{ text: "Row()" }])
  assert.equal(editor.webView("chat"), undefined)
  const page = await startChat()
  await page.postMessage({ type: "send", text: "Review my changes" })
  await page.output({ id: 4, result: { turn: { id: "turn" } } })
  respond()
  assert.equal(await provideHints("go", "manual"), [{ text: "Row()" }])
  assert.equal(page.input.length, 5)
  assert.ok(!JSON.stringify(page.input).includes("a.tab"))
  assert.ok(!editor.requests[1]!.body.includes("Review my changes"))
  assert.equal((await snapshot(page)).status, "working")
  page.close()
  respond()
  assert.equal(await provideHints("go", "manual"), [{ text: "Row()" }])
})

test("model choices use the advertised efforts and apply to the next turn", async () => {
  const page = await startChat()
  const model = { model: "test", displayName: "Test", defaultReasoningEffort: "medium",
    supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "medium" }] }
  await page.output({ id: 3, result: { data: [model, { ...model, model: "hidden", hidden: true },
    { ...model, model: "other", displayName: "Other" }] } })
  const state = await snapshot(page)
  assert.equal(state.models.length, 2)
  assert.equal(state.effort, "medium")
  await page.postMessage({ type: "choose", model: "other", effort: "low" })
  await page.postMessage({ type: "choose", model: "hidden", effort: "low" })
  await page.postMessage({ type: "choose", model: "other", effort: "max" })
  await run("chatTab")
  await page.postMessage({ type: "send", text: "Review" })
  assert.equal(page.input.at(-1), { id: 4, method: "turn/start", params: {
    ...readOnly, threadId: "thread", model: "other", effort: "low",
    input: [{ type: "text", text: "Review", text_elements: [] }],
  } })
  await page.output({ id: 4, result: { turn: { id: "turn" } } })
  await page.postMessage({ type: "choose", model: "test", effort: "medium" })
  const next = await snapshot(page)
  assert.equal(next.status, "working")
  assert.equal(next.model, "test")
  assert.equal(page.input.length, 5)
})

test("model list failure leaves an active turn alone", async () => {
  const page = await startChat()
  await page.postMessage({ type: "send", text: "Review" })
  await page.output({ id: 3, error: { message: "model/list unavailable" } })
  const state = await snapshot(page)
  assert.equal(state.status, "working")
  assert.equal(state.error, "")
})

test("favorite pairs and last choice survive a new thread and reopening chat", async () => {
  const page = await startChat()
  const catalog = { data: [{ model: "test", defaultReasoningEffort: "medium",
    supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "medium" }] },
    { model: "other", defaultReasoningEffort: "high", supportedReasoningEfforts: [{ reasoningEffort: "high" }] }] }
  await page.output({ id: 3, result: catalog })
  const low = { model: "test", effort: "low" }
  const medium = { model: "test", effort: "medium" }
  for (const pair of [low, medium, { model: "other", effort: "low" }]) {
    await page.postMessage({ type: "favorite", ...pair })
  }
  assert.equal((await snapshot(page)).favorites, [low, medium])
  await page.postMessage({ type: "choose", ...low })
  await page.postMessage({ type: "favorite", ...low })
  await page.postMessage({ type: "new" })
  await page.output({ id: 5, result: { thread: { id: "another" }, model: "other", sandbox: { type: "readOnly" } } })
  await page.output({ id: 6, result: catalog })
  const next = await snapshot(page)
  assert.equal(next.model, "test")
  assert.equal(next.effort, "low")
  assert.equal(next.favorites, [medium])
  page.close()
  const reopened = await startChat()
  await reopened.output({ id: 3, result: catalog })
  const restored = await snapshot(reopened)
  assert.equal(restored.favorites, [medium])
  assert.equal(restored.effort, "low")
  await reopened.postMessage({ type: "send", text: "Next" })
  assert.equal(reopened.input.at(-1), { id: 4, method: "turn/start", params: {
    ...readOnly, threadId: "thread", ...low, input: [{ type: "text", text: "Next", text_elements: [] }],
  } })
  reopened.close()
  const changed = await startChat()
  await changed.output({ id: 3, result: { data: [{ model: "test", defaultReasoningEffort: "medium",
    supportedReasoningEfforts: [{ reasoningEffort: "medium" }] }] } })
  const fallback = await snapshot(changed)
  assert.equal(fallback.status, "ready")
  assert.equal(fallback.effort, "medium")
})

test("using the initial model remembers it even without opening the picker", async () => {
  const page = await startChat()
  const catalog = { data: [{ model: "test", defaultReasoningEffort: "medium",
    supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "medium" }] }] }
  await page.output({ id: 3, result: catalog })
  await page.postMessage({ type: "send", text: "Hello" })
  await snapshot(page)
  page.close()
  const reopened = await startChat()
  await reopened.output({ id: 3, result: { data: [{ ...catalog.data[0], defaultReasoningEffort: "low" }] } })
  assert.equal((await snapshot(reopened)).effort, "medium")
})

test("permission modes apply per turn, require full access confirmation and reset on new chat", async () => {
  const page = await startChat()
  let id = 4
  async function turn(mode: string, sandbox: string, reviewer = "user", approval = "on-request") {
    await page.postMessage({ type: "permission", mode })
    await page.postMessage({ type: "send", text: "Test" })
    assert.equal(page.input.at(-1), { id, method: "turn/start", params: {
      threadId: "thread", input: [{ type: "text", text: "Test", text_elements: [] }],
      sandboxPolicy: { type: sandbox }, approvalsReviewer: reviewer, approvalPolicy: approval,
    } })
    await page.output({ id: id++, result: { turn: { id: "turn" } } })
    await page.postMessage({ type: "permission", mode: "auto" })
    await page.output({ method: "turn/completed", params: { threadId: "thread", turn: { id: "turn", status: "completed" } } })
  }
  await turn("ask", "workspaceWrite")
  editor.answer("Cancel")
  await turn("full", "workspaceWrite")
  await turn("auto", "workspaceWrite", "auto_review")
  editor.answer("Allow full access for this chat")
  await turn("full", "dangerFullAccess", "user", "never")
  await turn("read", "readOnly")
  await turn("invalid", "readOnly")
  await page.postMessage({ type: "permission", mode: "ask" })
  await page.postMessage({ type: "new" })
  assert.equal((await snapshot(page)).permission, "read")
})

test("command groups track parallel completions, messages and interruptions", async () => {
  const page = await startChat()
  await page.postMessage({ type: "send", text: "Check" })
  await page.output({ id: 4, result: { turn: { id: "turn" } } })
  const command = (id: string, status = "inProgress", exitCode = 0) => page.output({
    method: status === "inProgress" ? "item/started" : "item/completed",
    params: { threadId: "thread", turnId: "turn", item: { type: "commandExecution", id, command: "echo " + id, status, exitCode } },
  })
  await command("a")
  await command("b")
  await command("c")
  await command("b", "completed")
  const running = (await snapshot(page)).lines.slice(1)
  assert.equal(running.map(line => line.role === "command" && [line.group, line.status]),
    [[1, "running"], [1, "completed"], [1, "running"]])
  await page.output({ method: "item/agentMessage/delta", params: {
    threadId: "thread", turnId: "turn", itemId: "answer", delta: "Next step",
  } })
  await command("d")
  await command("c", "failed", 2)
  await command("a", "declined")
  await page.output({ method: "turn/completed", params: {
    threadId: "thread", turn: { id: "turn", status: "interrupted" },
  } })
  const lines = (await snapshot(page)).lines
  assert.equal(lines.map(line => line.role === "command" ? [line.group, line.status] : line.text),
    ["Check", [1, "declined"], [1, "completed"], [1, "failed"], "Next step", [2, "stopped"], "Stopped"])
})
