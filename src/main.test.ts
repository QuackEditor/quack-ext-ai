import { accounts } from "quack"
import { assert, editor, provideHints, run, test } from "quack/test"
import { fill } from "./completion"
import { excluded } from "./privacy"

const fim = "https://api.deepseek.com/beta/completions"
const chat = "https://api.deepseek.com/chat/completions"
const enable = () => editor.signIn("deepseek", { name: "DeepSeek", server: "api.deepseek.com" })
function draft(text: string, path = "source.go") {
  const offset = text.indexOf("|")
  const parts = text.slice(0, offset).split("\n")
  const pos = { line: parts.length - 1, character: parts.at(-1)!.length }
  editor.setDocument(path, text.replace("|", ""), { selection: { start: pos, end: pos } })
}
function reply(text: string, reason = "stop") {
  editor.respond("POST", fim, { body: { choices: [{ text, finish_reason: reason }] } })
}
function edit(code: string) {
  const message = { content: JSON.stringify({ code }) }
  editor.respond("POST", chat, { body: { choices: [{ message, finish_reason: "stop" }] } })
}

test("set and remove the shared key only on command", async () => {
  draft("a.tab|()")
  assert.equal(await provideHints("go", "manual"), [])
  assert.equal(editor.requests.length, 0)
  editor.answer("DeepSeek")
  await run("setKey")
  assert.ok(await accounts.current("deepseek"))
  editor.answer("Cancel")
  await run("removeKey")
  assert.ok(await accounts.current("deepseek"))
  editor.answer("Remove key from all projects")
  await run("removeKey")
  assert.equal(await accounts.current("deepseek"), null)
})

test("one request, no duplicated parentheses and a fresh manual hint", async () => {
  enable()
  editor.setDocument("other.go", "unrelated")
  draft("a.tab|()")
  reply("Row()")
  assert.equal(await provideHints("go"), [{ text: "Row" }])
  const req = editor.requests[0]!
  assert.equal(req.url, fim)
  assert.equal(req.account, "deepseek")
  assert.equal(req.headers, { "Content-Type": "application/json" })
  assert.equal(JSON.parse(req.body), { prompt: "a.tab", suffix: "()", stream: false, max_tokens: 128, model: "deepseek-flash" })
  draft("a.tabR|()")
  assert.equal(await provideHints("go"), [{ text: "ow" }])
  assert.equal(editor.requests.length, 1)
  reply("ows")
  assert.equal(await provideHints("go", "manual"), [{ text: "ows" }])
  assert.equal(editor.requests.length, 2)
  assert.equal(editor.text("source.go"), "a.tabR()")
})

test("private files and ignore rules block both routes", async () => {
  enable()
  editor.answer("Add pattern")
  editor.answer("private/**")
  await run("ignore")
  reply("result")
  for (const path of [".env.local", "src/prod.env", ".aws/credentials", "test/key.pem", "ssh/id_rsa", "private/sub/file.go"]) {
    draft("x := |", path)
    assert.equal(await provideHints("go"), [])
    assert.equal(await provideHints("go", "manual"), [])
  }
  assert.equal(editor.requests.length, 0)
  editor.answer("Remove private/**")
  await run("ignore")
  assert.equal(await provideHints("go"), [{ text: "result" }])
  assert.ok(excluded("src/deep/a.local.ts", ["**/*.local.ts"]))
  assert.ok(excluded("a.local.ts", ["**/*.local.ts"]))
  assert.ok(!excluded("a.ts", ["**/*.local.ts"]))
})

test("untitled drafts allow both triggers, named drafts do not reuse their cache", async () => {
  enable()
  draft("x := |", "")
  reply("newValue")
  assert.equal(await provideHints("go"), [{ text: "newValue" }])
  assert.equal(await provideHints("go", "manual"), [{ text: "newValue" }])
  draft("x := |")
  reply("other")
  assert.equal(await provideHints("go"), [{ text: "other" }])
  assert.equal(editor.requests.length, 3)
})

test("preserves indentation on blank lines and trims a closing block", async () => {
  enable()
  draft("func f() {\r\n\t|\r\n}")
  reply("if ok {\n\t\treturn\n\t}\n}")
  assert.equal(await provideHints("go"), [{ text: "if ok {\n\t\treturn\n\t}" }])
  draft("  |")
  assert.equal(await provideHints("go"), [])
  assert.equal(editor.requests.length, 1)
})

test("replaces a transposed identifier tail using UTF-16 offsets", async () => {
  enable()
  draft("🦆fetchUs|re(id)")
  reply("er")
  assert.equal(await provideHints("go"), [{ text: "er", range: {
    start: { line: 0, character: 9 }, end: { line: 0, character: 11 },
  } }])
  assert.equal(JSON.parse(editor.requests[0]!.body).suffix, "(id)")
  reply("delete")
  assert.equal(await provideHints("go", "manual"), [])
})

test("a recent rename suggests a single edit across adjacent lines", async () => {
  enable()
  draft("row := load()|\nrow.paint()\nreturn row.height")
  reply("")
  await provideHints("go")
  draft("item := load()\nrow.paint()\nreturn row|.height")
  edit("item.paint()\nreturn item.height")
  assert.equal(await provideHints("go"), [{ text: "item.paint()\nreturn item.height", range: {
    start: { line: 1, character: 0 }, end: { line: 2, character: 17 },
  } }])
  assert.equal(editor.requests.length, 2)
  const req = editor.requests[1]!
  assert.equal(req.url, chat)
  const body = JSON.parse(req.body)
  assert.equal(body.model, "deepseek-flash")
  assert.equal(body.thinking.type, "disabled")
  assert.equal(JSON.parse(body.messages[1].content).editable, "row.paint()\nreturn row.height")
  edit("some other code")
  assert.equal(await provideHints("go", "manual"), [])
  assert.equal(editor.requests.length, 3)
})

test("empty, fenced or incomplete responses never become edits", async () => {
  enable()
  draft("x := |")
  for (const text of ["", "  ", "\x60\x60\x60go\nx\n\x60\x60\x60"]) {
    reply(text)
    assert.equal(await provideHints("go", "manual"), [])
  }
  reply("truncated", "length")
  assert.equal(await provideHints("go", "manual"), [])
})

test("rate limits back off silently and allow an explicit retry", async () => {
  enable()
  draft("x := |")
  editor.respond("POST", fim, { status: 429 })
  assert.equal(await provideHints("go"), [])
  assert.equal(editor.notices.length, 0)
  assert.equal(await provideHints("go"), [])
  assert.equal(editor.requests.length, 1)
  reply("value")
  assert.equal(await provideHints("go", "manual"), [{ text: "value" }])
})

test("keeps a nested closing delimiter when the suffix closes the outer call", async () => {
  enable()
  draft("render(|)")
  reply("size()")
  assert.equal(await provideHints("go"), [{ text: "size()" }])
})

test("propagates a new argument without changing unrelated code", async () => {
  enable()
  draft("load(first)|\nload(second)")
  reply("")
  await provideHints("go")
  draft("load(ctx, first)\nload(second)|")
  edit("load(ctx, second)")
  assert.equal(await provideHints("go"), [{ text: "load(ctx, second)", range: {
    start: { line: 1, character: 0 }, end: { line: 1, character: 12 },
  } }])
  edit("load(ctx, somethingElse)")
  assert.equal(await provideHints("go", "manual"), [])
  assert.equal(editor.requests.length, 3)
})

test("accepts a related two-line rewrite and refuses an unrelated expression", async () => {
  enable()
  draft("row := a.tabRow()\nreturn row.|")
  reply("")
  await provideHints("go")
  draft("row := a.tabRow()\nreturn row.height|")
  edit("return a.tabRow().height")
  assert.equal(await provideHints("go"), [{ text: "return a.tabRow().height", range: {
    start: { line: 0, character: 0 }, end: { line: 1, character: 17 },
  } }])
  assert.equal(editor.requests.at(-1)?.url, chat)
  draft("row := a.tabRow()\nreturn row.width|")
  edit("return a.tabRow().unrelated")
  assert.equal(await provideHints("go"), [])
})

test("manual completion works on a blank first line, automatic completion waits", async () => {
  enable()
  draft("|\nfunc main() {}")
  reply("package main")
  assert.equal(await provideHints("go"), [])
  assert.equal(editor.requests.length, 0)
  assert.equal(await provideHints("go", "manual"), [{ text: "package main" }])
  assert.equal(editor.requests.length, 1)
})

test("sends a bounded window without the path, older drafts or unrelated files", async () => {
  enable()
  reply("next")
  draft("PREVIOUS_CONTENT|", "old.go")
  await provideHints("go")
  draft("BEFORE\n" + "near\n".repeat(310) + "here|\n" + "next\n".repeat(310) + "AFTER", "private-name.go")
  await provideHints("go")
  const body = editor.requests[1]!.body
  assert.ok(!/old.go|PREVIOUS_CONTENT|private-name.go|BEFORE|AFTER/.test(body))
  assert.equal(JSON.parse(body).prompt, "near\n".repeat(300) + "here")
  assert.equal(JSON.parse(body).suffix, "\nnext".repeat(300))
})

test("do not reuse a suggestion after changing the suffix or excluding its file", async () => {
  enable()
  draft("a.tab|()")
  reply("Row")
  await provideHints("go")
  draft("a.tab|[i]")
  reply("s")
  assert.equal(await provideHints("go"), [{ text: "s" }])
  editor.answer("Add pattern")
  editor.answer("source.go")
  await run("ignore")
  assert.equal(await provideHints("go"), [])
  assert.equal(editor.requests.length, 2)
})

test("do not simplify an assignment to an existing variable", async () => {
  enable()
  draft("state = load()\nreturn state.|")
  reply("")
  await provideHints("go")
  draft("state = load()\nreturn state.value|")
  edit("return load().value")
  assert.equal(await provideHints("go"), [])
  assert.equal(editor.requests.at(-1)?.url, fim)
})

test("a new argument for load does not apply to reload", async () => {
  enable()
  draft("load(first)|\nreload(second)")
  reply("")
  await provideHints("go")
  draft("load(ctx, first)\nreload(second)|")
  edit("reload(ctx, second)")
  assert.equal(await provideHints("go"), [])
  assert.equal(editor.requests.at(-1)?.url, fim)
})

test("keeps distant definitions on both sides within separate character limits", async () => {
  enable()
  const line = "x".repeat(79)
  const before = "func loadRow() {}\n" + (line + "\n").repeat(199) + "row := "
  const after = ("\n" + line).repeat(199) + "\nfunc drawRow() {}"
  draft(line + "\n" + before + "|" + after + "\n" + line)
  reply("loadRow()")
  assert.equal(await provideHints("go"), [{ text: "loadRow()" }])
  const body = JSON.parse(editor.requests[0]!.body)
  assert.equal(body.prompt, before)
  assert.equal(body.suffix, after)
})

function suggestion(source: string, text: string, language = "go", indentUnit?: string) {
  const [prompt, suffix] = source.split("|") as [string, string]
  const lines = prompt.split("\n")
  const position = { line: lines.length - 1, character: lines.at(-1)!.length }
  return fill({ kind: "fill", prompt, suffix, remove: "" }, text, { position, language, indentUnit })
}

test("put a new statement on its own line after finished code", async () => {
  enable()
  draft("func f() {\n\trow := load()|\n}")
  reply("    return row")
  assert.equal(await provideHints("go"), [{ text: "\n\treturn row" }])
  assert.equal(suggestion("  start();|", "run()", "typescript"), { text: "\n  run()" })
  assert.equal(suggestion("  start();|", "\n        run()", "typescript"), { text: "\n  run()" })
})

test("indent new blocks, reuse closing braces and respect the editor override", () => {
  assert.equal(suggestion("func f() {|\n}", "return 1\n}"), { text: "\n\treturn 1" })
  assert.equal(suggestion("func f() {|\n}", "return 1\n}\n"), { text: "\n\treturn 1" })
  assert.equal(suggestion("  if (ok) {|}", "return 1\n}", "typescript", "  "), { text: "\n    return 1\n  " })
  assert.equal(suggestion("func f() {|", "   if ok {\n  run()\n      }\n}", "go", "   "),
    { text: "\n   if ok {\n      run()\n   }\n}" })
  assert.equal(suggestion("func f() {|\n}", "if ok {\nreturn\n}"), { text: "\n\tif ok {\n\t\treturn\n\t}" })
})

test("align blank lines without doubling indentation or inserting another blank line", () => {
  const at = "func f() {\n\t|\n}"
  for (const result of ["run()", "  run()", "\t\trun()", "\n        run()"]) {
    assert.equal(suggestion(at, result), { text: "run()" })
  }
  assert.equal(suggestion("  if (ready) {\n  |", "run()", "javascript", "  "), { text: "  run()" })
  assert.equal(suggestion("if (ready) {\n      |", "run()", "javascript", "  "), {
    text: "  run()", range: { start: { line: 1, character: 0 }, end: { line: 1, character: 6 } },
  })
})

test("match nested Python blocks while preserving a dedent", () => {
  assert.equal(suggestion("def check(x):|", "if x:\n  return True\nreturn False", "python"),
    { text: "\n    if x:\n        return True\n    return False" })
})

test("leave inline expressions, literal contents and non-code text alone", () => {
  assert.equal(suggestion("a.tab|", "Row"), { text: "Row" })
  assert.equal(suggestion("row := a.tab|", "Row()"), { text: "Row()" })
  assert.equal(suggestion("x := value.|", "String()"), { text: "String()" })
  assert.equal(suggestion("  row := |", "load()"), { text: "load()" })
  assert.equal(suggestion("  row := |", "      load()"), { text: "load()" })
  assert.equal(suggestion("  getData()|", "\n.map(f)\n  .filter(g)", "typescript", "  "),
    { text: "\n    .map(f)\n    .filter(g)" })
  assert.equal(suggestion("  load()|", ".value"), { text: ".value" })
  assert.equal(suggestion("  call(|)", "load()"), { text: "load()" })
  assert.equal(suggestion("  // load()|", " return value"), { text: " return value" })
  assert.equal(suggestion("x := \x60line\n  |", "    indent"), { text: "    indent" })
  assert.equal(suggestion("  |", "    body", "markdown"), { text: "    body" })
})

test("align selectTab's new if with the surrounding loop and assignment", () => {
  const before = "func (a *app) selectTab(i int) {\n\ta.Active = i\n\tlast := 0\n" +
    "\tfor _, t := range a.Tabs {\n\t\tlast = max(last, t.Used)\n\t}\n"
  const after = "\n\ta.Tabs[i].Used = last + 1\n}"
  const block = "\tif a.nav.trim(a.Tabs[i].Name) {\n\t\ta.nav.save()\n\t}"
  for (const prefix of ["", "\t", "\t\t"]) {
    const hint = suggestion(before + prefix + "|" + after, block, "go", "\t")
    if (!hint) throw new Error("Missing selectTab hint")
    const keep = hint.range?.start.character ?? prefix.length
    assert.equal(prefix.slice(0, keep) + hint.text, block)
    if (prefix === "\t") assert.equal(hint.range, undefined)
  }
})

test("rename at the caret updates later uses across untouched lines", async () => {
  enable()
  const tail = " := load()\n\nrow.paint()\nkeep()\nreturn row.height\n}"
  draft("row := load()|\n\nrow.paint()\nkeep()\nreturn row.height\n}")
  reply("")
  await provideHints("go")
  draft("item|" + tail)
  edit("item.paint()\nkeep()\nreturn item.height")
  assert.equal(await provideHints("go"), [{
    text: " := load()\n\nitem.paint()\nkeep()\nreturn item.height",
    range: { start: {line: 0, character: 4}, end: {line: 4, character: 17} },
  }])
  const request = editor.requests[1]!
  assert.equal(request.url, chat)
  const data = JSON.parse(JSON.parse(request.body).messages[1].content)
  assert.equal(data.before, "item := load()\n")
  assert.equal(data.editable, "row.paint()\nkeep()\nreturn row.height")
  assert.equal(data.after, "}")
  edit("item.paint()\ndrop()\nreturn item.height")
  assert.equal(await provideHints("go", "manual"), [])
  assert.equal(editor.text("source.go"), "item" + tail)
})

test("after adding an argument, offer changes below without moving the caret", async () => {
  enable()
  draft("load(first)|\nload(second)\nload(third)")
  reply("")
  await provideHints("go")
  draft("load(ctx, |first)\nload(second)\nload(third)")
  edit("load(ctx, second)\nload(ctx, third)")
  assert.equal(await provideHints("go"), [{
    text: "first)\nload(ctx, second)\nload(ctx, third)",
    range: { start: {line: 0, character: 10}, end: {line: 2, character: 11} },
  }])
})

test("manual Next Edit can replace two following lines with one without a prior snapshot", async () => {
  enable()
  draft("init()|\nrow := load()\nreturn row.height\n}\nfunc unrelated() {}")
  edit("init()\nreturn load().height")
  assert.equal(await provideHints("go", "manual"), [{
    text: "\nreturn load().height",
    range: { start: {line: 0, character: 6}, end: {line: 2, character: 17} },
  }])
  const req = JSON.parse(JSON.parse(editor.requests[0]!.body).messages[1].content)
  assert.equal(req.editable, "init()\nrow := load()\nreturn row.height")
  assert.equal(req.cursor, { line: 0, character: 6 })
  assert.equal(req.after, "}\nfunc unrelated() {}")
  edit("init()\nunrelated()")
  assert.equal(await provideHints("go", "manual"), [])
})

test("a completed edit can adapt following code or suggest an insertion in one call", async () => {
  enable()
  draft("if ready|\nrender()\nkeep()")
  reply("")
  await provideHints("go")
  draft("if ready {|\nrender()\nkeep()")
  edit("if ready {\n\trender()\n}\nkeep()")
  assert.equal(await provideHints("go"), [{
    text: "\n\trender()\n}", range: { start: {line: 0, character: 10}, end: {line: 1, character: 8} },
  }])
  const message = { content: JSON.stringify({ insert: "log()" }) }
  editor.respond("POST", chat, { body: { choices: [{ message, finish_reason: "stop" }] } })
  assert.equal(await provideHints("go", "manual"), [{ text: "\n\tlog()" }])
  assert.equal(editor.requests.length, 3)
})

test("the first automatic request on a blank line can rewrite the code below", async () => {
  enable()
  draft("func f() {\n\t|\n\trow := load()\n\treturn row.height\n}")
  edit("\t\n\treturn load().height")
  assert.equal(await provideHints("go"), [{
    text: "\n\treturn load().height",
    range: { start: {line: 1, character: 1}, end: {line: 3, character: 18} },
  }])
  edit("\t\n\treturn unrelated()")
  assert.equal(await provideHints("go"), [])
})

test("a partial member in an assignment still uses fill in the middle", async () => {
  enable()
  draft("x := a.t|\nuse(x)")
  reply("")
  await provideHints("go")
  draft("x := a.ta|\nuse(x)")
  reply("bRow()")
  assert.equal(await provideHints("go"), [{ text: "bRow()" }])
  assert.equal(editor.requests[1]!.url, fim)
})
