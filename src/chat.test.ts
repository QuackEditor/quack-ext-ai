import { assert, editor, provideHints, run, test } from "quack/test"
import type { FakeWebView } from "quack/test"
import { titleInstruction } from "./wire"
import type { State } from "./shared"

const readOnly = { sandboxPolicy: { type: "readOnly" }, approvalPolicy: "on-request", approvalsReviewer: "user" }

async function snapshot(page: FakeWebView) {
  // Rendering is coalesced on a short timer.
  await new Promise<void>(resolve => setTimeout(resolve, 110))
  return page.messages.at(-1) as State
}

async function startChat() {
  await run("chat")
  const page = editor.webView("chat")!
  assert.equal(page.program, "codex")
  await page.output({ id: 1, result: { userAgent: "test" } })
  assert.equal(page.input.slice(1), [
    { method: "initialized" },
    { method: "thread/start", id: 2, params: { approvalsReviewer: "user", approvalPolicy: "on-request", sandbox: "read-only", ephemeral: false, developerInstructions: titleInstruction } },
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
  editor.answer("Selection")
  await page.postMessage({ type: "context" })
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
  assert.equal(page.input.length, 4)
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
  const changed = await resumeChat("thread")
  await changed.output({ id: 3, result: { data: [] } })
  await changed.output({ id: 4, result: { data: [{ model: "test", defaultReasoningEffort: "medium",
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
  const reopened = await resumeChat("thread")
  await reopened.output({ id: 3, result: { data: [] } })
  await reopened.output({ id: 4, result: { data: [{ ...catalog.data[0], defaultReasoningEffort: "low" }] } })
  assert.equal((await snapshot(reopened)).effort, "medium")
})

test("permission modes apply per turn, require full access confirmation and carry over to new chats", async () => {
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
  editor.answer("Allow full access for all chats in this project")
  await turn("full", "dangerFullAccess", "user", "never")
  await turn("read", "readOnly")
  await turn("invalid", "readOnly")
  await page.postMessage({ type: "permission", mode: "ask" })
  await page.postMessage({ type: "new" })
  assert.equal((await snapshot(page)).permission, "ask")
  await page.output({ id, result: { thread: { id: "second" }, sandbox: { type: "readOnly" } } })
  await page.postMessage({ type: "permission", mode: "read" })
  await page.postMessage({ type: "switch", target: 1 })
  assert.equal((await snapshot(page)).permission, "read")
})

test("project permissions survive restart before the first message", async () => {
  const page = await startChat()
  editor.answer("Allow full access for all chats in this project")
  await page.postMessage({ type: "permission", mode: "full" })
  page.close()
  const reopened = await startChat()
  assert.equal((await snapshot(reopened)).permission, "full")
  await reopened.postMessage({ type: "permission", mode: "read" })
  reopened.close()
  assert.equal((await snapshot(await startChat())).permission, "read")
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

async function resumeChat(threadId: string) {
  await run("chat")
  const page = editor.webView("chat")!
  await page.output({ id: 1, result: {} })
  assert.equal(page.input[2], { method: "thread/resume", id: 2, params: {
    threadId, excludeTurns: true, approvalsReviewer: "user", approvalPolicy: "on-request", sandbox: "read-only",
  } })
  await page.output({ id: 2, result: { thread: { id: threadId }, model: "test", cwd: "/work/demo", sandbox: { type: "readOnly" } } })
  assert.equal(page.input[3], { method: "thread/turns/list", id: 3, params: {
    threadId, sortDirection: "desc", limit: 6, itemsView: "summary",
  } })
  return page
}

test("parallel turns route out-of-order replies, approvals, interrupts and unread state by chat", async () => {
  const page = await startChat()
  await page.postMessage({ type: "permission", mode: "ask" })
  await page.postMessage({ type: "send", text: "First" })
  const first = (await snapshot(page)).key
  await page.postMessage({ type: "new" })
  await page.output({ id: 5, result: { thread: { id: "second" }, sandbox: { type: "readOnly" } } })
  const second = (await snapshot(page)).key
  await page.postMessage({ type: "send", key: first, text: "Stale action" })
  await page.postMessage({ type: "send", key: second, text: "Second" })
  assert.equal(page.input.length, 8)
  await page.output({ id: 7, result: { turn: { id: "b" } } })
  await page.output({ id: 4, result: { turn: { id: "a" } } })
  await page.output({ method: "item/agentMessage/delta", params: {
    threadId: "thread", turnId: "a", itemId: "answer", delta: "Background" } })
  await page.output({ method: "item/commandExecution/requestApproval", id: 123,
    params: { threadId: "thread", turnId: "a", command: "git status" } })
  const active = await snapshot(page)
  assert.equal(active.lines, [{ role: "you", text: "Second" }])
  assert.equal([active.permission, active.running, active.waiting, active.approval], ["ask", 1, 1, null])
  await page.postMessage({ type: "decide", id: 123, allow: true })
  assert.equal(page.input.length, 8)
  await page.postMessage({ type: "switch", target: first })
  const restored = await snapshot(page)
  assert.equal([restored.lines.at(-1)?.text, restored.approval?.id, restored.permission], ["Background", 123, "ask"])
  await page.postMessage({ type: "decide", id: 123, allow: false })
  assert.equal(page.input.at(-1), { id: 123, result: { decision: "decline" } })
  await page.postMessage({ type: "stop" })
  assert.equal(page.input.at(-1), { method: "turn/interrupt", id: 8, params: { threadId: "thread", turnId: "a" } })
  await page.output({ method: "turn/completed", params: { threadId: "second", turn: { id: "b", status: "completed" } } })
  assert.equal((await snapshot(page)).unread, 1)
  await page.postMessage({ type: "switch", target: second })
  assert.equal((await snapshot(page)).unread, 0)
})

test("reopen the last selected thread, load earlier messages and continue with saved access", async () => {
  const page = await startChat()
  await page.postMessage({ type: "permission", mode: "ask" })
  await page.postMessage({ type: "send", text: "Original" })
  await page.output({ method: "turn/completed", params: { threadId: "thread", turn: { id: "a", status: "completed" } } })
  const first = (await snapshot(page)).key
  editor.answer("Allow full access for all chats in this project")
  await page.postMessage({ type: "permission", mode: "full" })
  editor.answer("Project review")
  await page.postMessage({ type: "rename", target: first })
  await page.postMessage({ type: "new" })
  await page.output({ id: 5, result: { thread: { id: "second" }, sandbox: { type: "readOnly" } } })
  await page.postMessage({ type: "send", text: "Another" })
  await page.postMessage({ type: "switch", target: first })
  page.close()
  const reopened = await resumeChat("thread")
  await reopened.output({ id: 3, result: { data: [{ items: [
    { type: "userMessage", content: [{ type: "text", text: "Original\n\nSelected text:\nsecret" }] },
    { type: "agentMessage", text: "# Chat title: Original topic\n\nReply" },
  ] }], nextCursor: "earlier" } })
  const state = await snapshot(reopened)
  assert.equal(state.permission, "full")
  assert.equal(state.title, "Project review")
  assert.equal(state.sessions.length, 2)
  assert.equal(state.unread, 1)
  assert.equal(state.running, 0)
  assert.equal(state.lines.map(line => line.text), ["Original\n\n↳ Selection · 6 chars", "Reply"])
  await reopened.postMessage({ type: "older" })
  await reopened.output({ id: 5, result: { data: [{ items: [
    { type: "userMessage", content: [{ type: "text", text: "Explain\n\nQuackie instructions:\nrules\n\nAttached context:\nsrc/activation.go\nsecret\n\nexample.ts\nmore" }] },
    { type: "agentMessage", text: "Past" },
  ] }] } })
  assert.equal((await snapshot(reopened)).lines.slice(0, 2).map(line => line.text), ["Explain\n\n↳ src/activation.go", "Past"])
  await reopened.postMessage({ type: "send", text: "Continue" })
  assert.equal(reopened.input.at(-1), { method: "turn/start", id: 6, params: {
    sandboxPolicy: { type: "dangerFullAccess" }, approvalPolicy: "never", approvalsReviewer: "user",
    threadId: "thread", input: [{ type: "text", text: "Continue", text_elements: [] }],
  } })
  const other = state.sessions.find(e => e.key !== state.key)!
  await reopened.postMessage({ type: "archive", target: other.key })
  await reopened.postMessage({ type: "search", query: "ANOTH", archived: true, offset: 0 })
  assert.equal((await snapshot(reopened)).sessions.map(e => e.title), ["Another"])
  await reopened.postMessage({ type: "switch", target: other.key })
  await reopened.output({ id: 7, error: { message: "Thread unavailable" } })
  assert.equal((await snapshot(reopened)).status, "offline")
  await reopened.postMessage({ type: "switch", target: state.key })
  assert.equal((await snapshot(reopened)).status, "working")
})

test("archived chats survive restart and a mismatched resume cannot receive prompts", async () => {
  const page = await startChat()
  await page.postMessage({ type: "send", text: "Archived conversation" })
  const key = (await snapshot(page)).key
  await page.postMessage({ type: "archive", target: key })
  assert.equal((await snapshot(page)).running, 1)
  await page.output({ method: "turn/completed", params: { threadId: "thread", turn: { id: "a", status: "completed" } } })
  await page.postMessage({ type: "archive", target: key })
  page.close()

  await run("chat")
  const reopened = editor.webView("chat")!
  await reopened.output({ id: 1, result: {} })
  await reopened.output({ id: 2, result: { thread: { id: "fresh" }, sandbox: { type: "readOnly" } } })
  await reopened.postMessage({ type: "search", query: "", archived: true, offset: 0 })
  const archived = (await snapshot(reopened)).sessions
  assert.equal(archived.map(e => e.title), ["Archived conversation"])
  await reopened.postMessage({ type: "switch", target: archived[0]!.key })
  await reopened.output({ id: 4, result: { thread: { id: "fresh" }, sandbox: { type: "readOnly" } } })
  assert.equal((await snapshot(reopened)).status, "offline")
  await reopened.postMessage({ type: "send", text: "Should not leave the editor" })
  assert.equal(reopened.input.length, 5)
})

test("New chat reuses the only unsent thread even while connecting and preserves its attachment", async () => {
  const page = await startChat()
  const first = (await snapshot(page)).key
  await page.postMessage({ type: "new" })
  assert.equal(page.input.length, 4)
  await page.postMessage({ type: "send", text: "One" })
  await page.postMessage({ type: "new" })
  await page.postMessage({ type: "new" })
  assert.equal(page.input.length, 6)
  await page.output({ id: 5, result: { thread: { id: "blank" }, sandbox: { type: "readOnly" } } })
  editor.setDocument("test.txt", "hello", {
    selection: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } },
  })
  editor.answer("Selection")
  await page.postMessage({ type: "context" })
  const blank = await snapshot(page)
  await page.postMessage({ type: "switch", target: first })
  await page.postMessage({ type: "new" })
  const returned = await snapshot(page)
  assert.equal([returned.key, returned.attachment, returned.sessions.length], [blank.key, "Selection · 5 chars", 2])
  await page.postMessage({ type: "close", target: first })
  assert.equal(page.input.length, 7)
  editor.answer("Cancel")
  await page.postMessage({ type: "close", target: blank.key })
  assert.equal((await snapshot(page)).key, blank.key)
  editor.answer("Discard draft and close")
  await page.postMessage({ type: "close", target: blank.key })
  const remaining = await snapshot(page)
  assert.equal([remaining.key, remaining.sessions.length, remaining.running], [first, 1, 1])
  assert.equal(page.input.at(-1), { id: 7, method: "thread/unsubscribe", params: { threadId: "blank" } })
})

test("closing the last saved chat leaves one blank and retains project permissions", async () => {
  const page = await startChat()
  const first = (await snapshot(page)).key
  await page.postMessage({ type: "permission", mode: "ask" })
  await page.postMessage({ type: "send", text: "Saved" })
  await page.output({ method: "turn/completed", params: { threadId: "thread", turn: { id: "a", status: "completed" } } })
  await page.postMessage({ type: "close", target: first })
  assert.equal(page.input[5], { id: 5, method: "thread/unsubscribe", params: { threadId: "thread" } })
  await page.output({ id: 6, result: { thread: { id: "blank" }, sandbox: { type: "readOnly" } } })
  const state = await snapshot(page)
  assert.equal(state.permission, "ask")
  assert.equal(state.sessions.map(e => [e.title, e.open]), [["New chat", true], ["Saved", false]])
  await page.postMessage({ type: "new" })
  assert.equal([state.status, state.closable], ["ready", true])
  await page.postMessage({ type: "close", target: state.key })
  assert.equal(page.input[8], { id: 8, method: "thread/unsubscribe", params: { threadId: "blank" } })
  await page.output({ id: 9, result: { thread: { id: "fresh" }, sandbox: { type: "readOnly" } } })
  const fresh = await snapshot(page)
  assert.equal([fresh.key !== state.key, fresh.openKeys, fresh.permission], [true, [fresh.key], "ask"])
  await page.postMessage({ type: "switch", target: first })
  assert.equal(page.input.at(-1), { id: 11, method: "thread/resume", params: {
    threadId: "thread", approvalPolicy: "on-request", approvalsReviewer: "user", sandbox: "read-only", excludeTurns: true,
  } })
})

test("reopening reconnects a live turn and its pending patch without resubmitting", async () => {
  const page = await startChat()
  await page.postMessage({ type: "permission", mode: "ask" })
  await page.postMessage({ type: "send", text: "Update" })
  page.close()
  await run("chat")
  const next = editor.webView("chat")!
  const params = { threadId: "thread", turnId: "live", itemId: "patch" }
  await next.output({ method: "quackie/rejoin", params: { ...params, prompt: "Update", permission: "ask", cwd: "/work/demo", model: "test" } })
  await next.output({ method: "item/agentMessage/delta", params: { ...params, itemId: "msg", delta: "Part " } })
  await next.output({ method: "item/started", params: { ...params, item: {
    id: "patch", type: "fileChange", changes: [{ path: "test.txt", diff: "-old\n+new" }],
  } } })
  await next.output({ method: "item/fileChange/requestApproval", id: "choice", params })
  await next.output({ id: 1, result: {} })
  assert.equal(next.input.slice(1), [
    { method: "initialized" },
    { method: "thread/turns/list", id: 2, params: { threadId: "thread", sortDirection: "desc", limit: 6, itemsView: "summary" } },
    { method: "model/list", id: 3, params: {} },
  ])
  await next.output({ id: 2, result: { data: [
    { id: "live", status: "inProgress", items: [{ type: "userMessage", content: [{ text: "Update" }] }] },
    { id: "old", items: [{ type: "agentMessage", text: "Earlier" }] },
  ] } })
  await next.output({ method: "item/agentMessage/delta", params: { ...params, itemId: "msg", delta: "two" } })
  const state = await snapshot(next)
  assert.equal(state.lines.slice(0, 3).map(line => line.text), ["Earlier", "Update", "Part two"])
  assert.equal(state.running, 0)
  assert.equal(state.waiting, 1)
  assert.equal(state.permission, "ask")
  assert.equal(state.approval?.detail, "test.txt\n-old\n+new")
  await next.postMessage({ type: "decide", id: "choice", allow: true })
  await next.postMessage({ type: "decide", id: "choice", allow: true })
  await next.postMessage({ type: "stop" })
  assert.equal(next.input.slice(4), [
    { id: "choice", result: { decision: "accept" } },
    { method: "turn/interrupt", id: 4, params: { threadId: "thread", turnId: "live" } },
  ])
  await next.output({ method: "turn/completed", params: { threadId: "thread", turn: { id: "live", status: "interrupted" } } })
  assert.equal((await snapshot(next)).permission, "ask")
})

test("status clicks select the right category and cycle without redocking a tab", async () => {
  await run("chatTab")
  const page = editor.webView("chat")!
  for (const id of ["a", "b", "c"]) {
    await page.output({ method: "quackie/rejoin", params: { threadId: id, turnId: id, prompt: id } })
    if (id !== "a") await page.output({ method: "item/commandExecution/requestApproval", id,
      params: { threadId: id, turnId: id, command: "git status" } })
  }
  await page.output({ id: 1, result: { unread: {} } })
  await run("nextRunning")
  assert.equal((await snapshot(page)).title, "a")
  await run("nextApproval")
  const first = (await snapshot(page)).approval?.id
  assert.ok(first === "b" || first === "c")
  await run("nextApproval")
  assert.equal((await snapshot(page)).approval?.id, first === "b" ? "c" : "b")
  await run("nextApproval")
  assert.equal((await snapshot(page)).approval?.id, first)
  assert.equal(page.location, "tab")
  assert.equal(page.input.length, 8)
})

test("a hidden chat stays unread until its reply is displayed", async () => {
  await run("chat")
  const page = editor.webView("chat")!
  await page.output({ method: "quackie/rejoin", params: { threadId: "a", turnId: "new", prompt: "Update" } })
  await page.output({ id: 1, result: { unread: {} } })
  page.setVisible(false)
  await page.output({ method: "turn/completed", params: { threadId: "a", turn: { id: "new", status: "completed" } } })
  assert.equal((await snapshot(page)).unread, 1)
  assert.equal(page.input.length, 4)
  page.setVisible(true)
  assert.equal((await snapshot(page)).unread, 0)
  assert.equal(page.input.at(-1), { method: "quackie/seen", params: { threadId: "a", turnId: "new" } })
  assert.equal(page.input.length, 5)
})

test("a cold unread click waits for the matching history and skips the reply just read", async () => {
  await run("nextUnread")
  const page = editor.webView("chat")!
  await page.output({ id: 1, result: { unread: { a: "first", b: "second" } } })
  const resume = page.input[2] as { method: string, params: { threadId: string } }
  assert.equal(resume.method, "thread/resume")
  const id = resume.params.threadId
  assert.ok(id === "a" || id === "b")
  await page.output({ id: 2, result: { thread: { id }, sandbox: { type: "readOnly" } } })
  assert.equal((await snapshot(page)).unread, 2)
  const turn = id === "a" ? "first" : "second"
  await page.output({ id: 3, result: { data: [{ id: turn, status: "completed", items: [{ type: "agentMessage", text: "Done" }] }] } })
  assert.equal((await snapshot(page)).unread, 1)
  assert.equal(page.input.at(-1), { method: "quackie/seen", params: { threadId: id, turnId: turn } })
  await run("nextUnread")
  const next = page.input.at(-1) as typeof resume
  assert.equal(next.params.threadId, id === "a" ? "b" : "a")
})

test("an approval click from a closed panel leaves other replies unread", async () => {
  await run("nextApproval")
  const page = editor.webView("chat")!
  for (const id of ["running", "blocked"]) {
    await page.output({ method: "quackie/rejoin", params: { threadId: id, turnId: id, prompt: id } })
  }
  await page.output({ method: "item/commandExecution/requestApproval", id: 21,
    params: { threadId: "blocked", turnId: "blocked", command: "git status" } })
  await page.output({ id: 1, result: { unread: { other: "unseen" } } })
  const chat = await snapshot(page)
  assert.equal([chat.title, chat.approval?.id, chat.running, chat.waiting, chat.unread], ["blocked", 21, 1, 1, 1])
  const other = chat.sessions.find(e => e.unread)!
  await page.postMessage({ type: "archive", target: other.key })
  assert.equal((await snapshot(page)).unread, 1)
  assert.equal(page.input.map(m => (m as { method: string }).method), [
    "initialize", "initialized", "thread/turns/list", "model/list", "thread/turns/list", "model/list",
  ])
  await run("nextUnread")
  const resume = page.input.at(-1) as { method: string, params: { threadId: string } }
  assert.equal([resume.method, resume.params.threadId], ["thread/resume", "other"])
})

test("the first reply supplies a hidden title without a second turn", async () => {
  const page = await startChat()
  await page.postMessage({ type: "send", text: "Explain this file" })
  const delta = (delta: string) => page.output({ method: "item/agentMessage/delta",
    params: { threadId: "thread", itemId: "answer", delta } })
  await delta("# Cha")
  await delta("t title: Window")
  const pending = await snapshot(page)
  assert.equal(pending.lines.length, 1)
  assert.equal(pending.title, "Explain this file")
  await delta(" layout\n")
  await delta("\n# Details\n")
  await delta("Body")
  const state = await snapshot(page)
  assert.equal(state.title, "Window layout")
  assert.equal(state.sessions[0]?.title, state.title)
  assert.equal(state.lines.at(-1)?.text, "# Details\nBody")
  await page.output({ method: "item/completed", params: { threadId: "thread",
    item: { type: "agentMessage", id: "answer", text: "# Chat title: Window layout\n\n# Details\nBody." } } })
  await page.output({ method: "turn/completed", params: { threadId: "thread", turn: { id: "a", status: "completed" } } })
  assert.equal((await snapshot(page)).lines.at(-1)?.text, "# Details\nBody.")
  assert.equal(page.input.length, 5)
})

test("ordinary Markdown headings remain visible when Codex omits the title", async () => {
  const page = await startChat()
  await page.postMessage({ type: "send", text: "Explain" })
  await page.output({ method: "item/completed", params: { threadId: "thread",
    item: { type: "agentMessage", id: "answer", text: "# Details\nBody" } } })
  const state = await snapshot(page)
  assert.equal(state.title, "Explain")
  assert.equal(state.lines.at(-1)?.text, "# Details\nBody")
})

test("a new chat can close before Codex finishes opening it", async () => {
  const page = await startChat()
  const first = (await snapshot(page)).key
  await page.postMessage({ type: "send", text: "One" })
  await page.postMessage({ type: "new" })
  const blank = await snapshot(page)
  assert.equal([blank.status, blank.closable], ["connecting", true])
  await page.postMessage({ type: "close", key: blank.key, target: blank.key })
  assert.equal((await snapshot(page)).key, first)
  await page.output({ id: 5, result: { thread: { id: "late" }, sandbox: { type: "readOnly" } } })
  assert.equal(page.input.at(-1), { id: 6, method: "thread/unsubscribe", params: { threadId: "late" } })
  const remaining = await snapshot(page)
  assert.equal([remaining.key, remaining.openKeys, remaining.running], [first, [first], 1])
})
