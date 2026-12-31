import { assert, editor, items, openItem, run, runAction, test } from "quack/test"
import type { Json } from "quack"
import { displayPrompt } from "./wire"
import type { State } from "./shared"

const path = "src/demo.ts"
const selection = { start: { line: 0, character: 6 }, end: { line: 0, character: 9 } }
const patch = "diff --git a/src/demo.ts b/src/demo.ts\n--- a/src/demo.ts\n+++ b/src/demo.ts\n@@ -1 +1 @@\n-const old\n+const bad\n"

function reply(result: Json, finish_reason = "stop") {
  editor.signIn("deepseek", { name: "DeepSeek", server: "api.deepseek.com" })
  const message = { content: JSON.stringify(result) }
  editor.respond("POST", "https://api.deepseek.com/chat/completions", { body: { choices: [{ message, finish_reason }] } })
}

test("edit uses the unsaved selection and a revision-bound preview only", async () => {
  editor.setDocument(path, "const bad", { selection })
  reply({ code: "good" })
  editor.answer("Rename")
  await run("edit")
  assert.equal(editor.text(path), "const bad")
  assert.equal(editor.previews[0]?.edits, [{ range: selection, text: "good" }])
  assert.ok(editor.previews[0]?.revision)
  assert.equal(JSON.parse(JSON.parse(editor.requests[0]!.body).messages[1].content).editable, "bad")
})

test("fix targets a chosen diagnostic and keeps CRLF", async () => {
  editor.setDocument(path, "foo()\r\nbar()")
  editor.setDiagnostics([{ path, position: selection.start, message: "missing foo" }])
  editor.answer("missing foo")
  reply({ code: "baz()\nbar()" })
  await run("fix")
  assert.equal(editor.previews[0]?.edits[0]?.text, "baz()\r\nbar()")
})

test("tests are drafts, incomplete output and private files never create edits", async () => {
  editor.setDocument(".env", "const bad", { selection })
  reply({ code: "tests" })
  await run("tests")
  assert.equal(editor.requests.length, 0)
  editor.setDocument(path, "const bad", { selection })
  reply({ code: "partial" }, "length")
  await run("tests")
  assert.equal(editor.drafts, [])
  reply({ code: "tests" })
  await run("tests")
  assert.equal(editor.drafts, ["tests"])
  assert.equal(editor.text(path), "const bad")
})

test("draft review marks only matching lines, opens source and dismisses", async () => {
  editor.setDocument(path, "const bad")
  editor.setGitDiff({ patch, skippedDrafts: 0, truncated: false })
  reply({ findings: [{ path, line: 1, message: "Missing value" }] })
  editor.answer("Unstaged with drafts")
  await run("review")
  assert.equal(editor.notices, [])
  const row = (await items("review"))[0]!
  assert.equal(row.label, "Missing value")
  assert.equal(editor.annotations(path), [{ line: 0, color: "purple", label: "AI · Missing value" }])
  await openItem("review", row.id)
  assert.equal(editor.opened[0]?.path, path)
  reply({ code: "const bad = 1" })
  await runAction("review", row.id, "fix")
  assert.equal(editor.previews.length, 1)
  await runAction("review", row.id, "dismiss")
  assert.equal(editor.annotations(path), [])
})

test("review rejects excluded files, skipped drafts and invented locations", async () => {
  reply({ findings: [{ path: "unrelated", line: 1, message: "Bad" }] })
  for (const diff of [
    { patch: patch.replaceAll(path, ".env"), skippedDrafts: 0 },
    { patch, skippedDrafts: 1 }, { patch, skippedDrafts: 0 },
  ]) {
    editor.setGitDiff({ ...diff, truncated: false })
    editor.answer("Staged")
    await run("review")
  }
  assert.equal(editor.requests.length, 1)
  assert.equal(editor.notices.length, 3)
  assert.equal((await items("review"))[0]?.id, "summary")
})

test("Ask collects draft context before opening chat and allows removing individual chips", async () => {
  editor.setDocument(path, "const bad", { selection })
  await run("ask", { kind: "selection", path })
  const page = editor.webView("chat")!
  await page.output({ id: 1, result: {} })
  await page.output({ id: 2, result: { thread: { id: "thread" }, cwd: "/work", sandbox: { type: "readOnly" } } })
  editor.answer("Current file")
  await page.postMessage({ type: "context" })
  await new Promise<void>(resolve => setTimeout(resolve, 120))
  assert.equal((page.messages.at(-1) as State).error, "")
  assert.equal((page.messages.at(-1) as State).attachments, [path + ":1", path])
  await page.postMessage({ type: "remove", index: 0 })
  editor.answer("Use Go")
  await run("instructions")
  await page.postMessage({ type: "send", text: "/explain" })
  const input = JSON.stringify(page.input.at(-1))
  assert.ok(input.includes("Explain how") && input.includes("Use Go") && input.includes("const bad") && !input.includes(path + ":1"))
  page.close()
})

test("review refuses to fix an edited draft even if the reported line still matches", async () => {
  editor.setDocument(path, "const bad")
  editor.setGitDiff({ patch, skippedDrafts: 0, truncated: false })
  reply({ findings: [{ path, line: 1, message: "Missing value" }] })
  editor.answer("Staged")
  await run("review")
  const row = (await items("review"))[0]!
  editor.setDocument(path, "const bad\nchanged")
  await editor.emit("activate", { path })
  await runAction("review", row.id, "fix")
  assert.equal(editor.requests.length, 1)
  assert.equal(editor.annotations(path), [])
  assert.equal(editor.previews, [])
})

test("project shortcuts and sounds are opt-in and chat context uses live editor data", async () => {
  editor.setDocument(path, "function first() {}\nfunction second() {}")
  editor.setSymbols([{ name: "first", line: 0 }, { name: "second", line: 1 }])
  editor.setDiagnostics([{ path, position: selection.start, message: "Check first" }])
  editor.answer("Add command")
  editor.answer("inspect")
  editor.answer("Inspect this function")
  await run("prompts")
  await run("sounds")
  await run("chat")
  const page = editor.webView("chat")!
  await page.output({ id: 1, result: {} })
  await page.output({ id: 2, result: { thread: { id: "thread" }, sandbox: { type: "readOnly" } } })
  editor.answer("Symbol")
  editor.answer("first")
  await page.postMessage({ type: "context" })
  editor.answer("Problems")
  editor.answer(["Check first"])
  await page.postMessage({ type: "context" })
  await page.postMessage({ type: "send", text: "/inspect" })
  const input = JSON.stringify(page.input.at(-1))
  assert.ok(input.includes("Inspect this function") && input.includes("function first") && !input.includes("function second") && input.includes("Check first"))
  await page.output({ id: 4, result: { turn: { id: "turn" } } })
  await page.output({ method: "turn/completed", params: { threadId: "thread", turn: { id: "turn", status: "completed" } } })
  await new Promise<void>(resolve => setTimeout(resolve, 75))
  assert.equal(editor.sounds, ["completion"])
  page.close()
})

test("large unsaved tabs reach the turn intact and oversized additions leave existing chips alone", async () => {
  const first = "a".repeat(320000) + " first end"
  const second = "🌍".repeat(80000) + " second end"
  editor.setDocument("one.ts", first)
  editor.setDocument("two.ts", second)
  editor.setDocument("extra.ts", "<".repeat(60000))
  await run("chat")
  const page = editor.webView("chat")!
  await page.output({ id: 1, result: {} })
  await page.output({ id: 2, result: { thread: { id: "thread" }, sandbox: { type: "readOnly" } } })
  editor.answer("Open tabs")
  editor.answer(["one.ts", "two.ts"])
  await page.postMessage({ type: "context" })
  editor.answer("Current file")
  await page.postMessage({ type: "context" })
  await new Promise<void>(resolve => setTimeout(resolve, 120))
  const state = page.messages.at(-1) as State
  assert.equal(state.attachments, ["one.ts", "two.ts"])
  assert.ok(state.error.includes("extra.ts"))
  await page.postMessage({ type: "send", text: "Compare" })
  const turn = page.input.at(-1) as { params: { input: { text: string }[] } }
  assert.ok(turn.params.input[0]!.text === "Compare\n\nAttached context: one.ts, two.ts\none.ts\n" + first + "\n\ntwo.ts\n" + second)
  assert.equal(displayPrompt(turn.params.input[0]!.text), "Compare\n\n↳ one.ts, two.ts")
  page.close()
})
