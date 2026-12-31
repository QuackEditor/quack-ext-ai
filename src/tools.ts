import { accounts, commands, documents, QuackError, ui, type CommandContext, type Range } from "quack"
import { active, type Ask } from "./context"
import { excluded, patterns } from "./privacy"
import { generate } from "./deepseek"
import { registerReview } from "./review"
import { fields, text } from "./wire"

export async function guarded(ctx: CommandContext, run: () => Promise<void>) {
  try {
    await run()
  } catch (e) {
    if (ctx.signal.aborted || e instanceof QuackError && e.code === "Cancelled") return
    await ui.notify(e instanceof Error ? e.message : String(e), "warning")
  }
}

async function draft() {
  const doc = await active()
  if (excluded(doc.path, await patterns())) throw Error("This file is excluded from DeepSeek.")
  const data = await documents.read(doc.path)
  if (data.revision !== doc.revision) throw Error("The document changed. Try again.")
  return { ...doc, source: data.text }
}

type Draft = Awaited<ReturnType<typeof draft>>

async function suggest(ctx: CommandContext, doc: Draft, range: Range, instruction: string, tests = false) {
  if (!await accounts.current("deepseek")) throw Error("Run Quackie: Set DeepSeek API key first.")
  const lines = doc.source.split("\n")
  const { start, end } = range
  const offset = (line: number) => lines.slice(0, line).reduce((n, s) => n + s.length + 1, 0)
  const from = offset(start.line) + start.character
  const to = offset(end.line) + end.character
  if (to <= from || to - from > 16000) throw Error("Select between 1 and 16,000 characters.")
  const editable = doc.source.slice(from, to)
  const result = await generate(tests
    ? 'Write focused, runnable tests for editable using the language and conventions shown. Return {"code":"complete test file including imports"}. No fences.'
    : 'Follow instruction. Return {"code":"full replacement of editable only"}. Preserve unchanged text, whitespace and indentation. Never include before, after or Markdown fences.',
    { instruction, languageHint: /\.([a-z0-9]+)$/i.exec(doc.path)?.[1], editable,
      before: doc.source.slice(Math.max(0, from - 3000), from), after: doc.source.slice(to, to + 3000) }, ctx.signal)
  const code = text(fields(result).code)
  if (!code.trim() || code.includes("\0") || /^\s*```/.test(code)) throw Error("No usable code returned.")
  const replacement = code.replace(/\r?\n/g, doc.source.includes("\r\n") ? "\r\n" : "\n")
  const current = await active()
  if (current.path !== doc.path || current.revision !== doc.revision) throw Error("The draft changed. Run the command again.")
  if (tests) return ctx.newDraft(replacement)
  if (replacement === editable) return ui.notify("No changes suggested.")
  await ctx.previewEdits({ title: "Quackie suggestions", revision: doc.revision, edits: [{ range, text: replacement }] })
}

async function fix(ctx: CommandContext, doc: Draft, line: number, message: string) {
  const lines = doc.source.split("\n")
  if (line < 0 || line >= lines.length) throw Error("That line is no longer available.")
  const first = Math.max(0, line - 10), last = Math.min(lines.length - 1, line + 10)
  const range = { start: { line: first, character: 0 }, end: { line: last, character: lines[last]!.replace(/\r$/, "").length } }
  await suggest(ctx, doc, range, "Fix the problem on line " + (line - first + 1) + " of editable with minimal changes. Report: " + message)
}

export function registerTools(ask: Ask) {
  for (const id of ["edit", "tests", "fix"]) {
    commands.register(id, { run: ctx => guarded(ctx, async () => {
      const doc = await draft()
      if (id === "fix") {
        const problems = (await ctx.diagnostics()).items.filter(p => p.path === doc.path)
        const distance = (line: number) => Math.abs(line - doc.selection.start.line)
        problems.sort((a, b) => distance(a.position.line) - distance(b.position.line))
        if (!problems.length) throw Error("No diagnostics for this file.")
        const problem = await ctx.pick(problems.map(p => ({ label: p.message.replace(/\s+/g, " ").slice(0, 180),
          note: "Line " + (p.position.line + 1), value: p })), { title: "Fix with DeepSeek" })
        if (problem) await fix(ctx, doc, problem.position.line, problem.message)
        return
      }
      const { start, end } = doc.selection
      if (doc.selections.length !== 1 || start.line === end.line && start.character === end.character)
        throw Error("Select one block of code first.")
      const instruction = id === "tests" ? "Generate tests" : (await ctx.prompt({ title: "Edit selection with DeepSeek" }))?.trim()
      if (instruction) await suggest(ctx, doc, doc.selection, instruction, id === "tests")
    }) })
  }
  registerReview(ask, guarded, async (ctx, finding) => {
    const doc = await draft()
    if (doc.path !== finding.path || (finding.revision && finding.revision !== doc.revision) || doc.source.split(/\r?\n/)[finding.line] !== finding.source)
      throw Error("Open the matching finding first. If the code changed, review again.")
    await fix(ctx, doc, finding.line, finding.message)
  })
}
