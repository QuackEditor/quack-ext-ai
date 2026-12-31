import { accounts, commands, documents, ui, views, type CommandContext, type ViewItem } from "quack"
import type { Ask } from "./context"
import { generate } from "./deepseek"
import { excluded, patterns } from "./privacy"
import { fields, text } from "./wire"

type Finding = { path: string, line: number, source: string, message: string, id: string, revision?: string }
type Action = (ctx: CommandContext, finding: Finding) => Promise<void>

// Validate both sides before sending any patch. Resolve model locations only
// against lines actually present on the new side of a reviewed hunk.
export function locations(patch: string, rules: string[]) {
  const files = new Map<string, Map<number, string>>()
  let rows: Map<number, string> | undefined
  let line = -1
  for (const row of patch.split("\n")) {
    if (row.startsWith("diff --git ")) {
      const path = /^diff --git a\/(.+) b\/\1$/.exec(row)?.[1]
      if (!path || path.startsWith("/") || path.includes("\\") || path.split("/").includes(".."))
        throw Error("Unsupported Git path. Review a smaller change.")
      if (excluded(path, rules)) throw Error("This diff includes an excluded file. Nothing sent.")
      rows = new Map()
      files.set(path, rows)
      line = -1
    } else if (row.startsWith("@@ ")) {
      line = Number(/^@@ -\d+(?:,\d+)? \+(\d+)/.exec(row)?.[1]) - 1
    } else if (rows && line >= 0 && /^[+ ]/.test(row)) {
      rows.set(line++, row.slice(1).replace(/\r$/, ""))
    }
  }
  if (!files.size) throw Error("No tracked changes to review.")
  return files
}

export function registerReview(ask: Ask, guard: (ctx: CommandContext, run: () => Promise<void>) => Promise<void>, fix: Action) {
  let findings: Finding[] = []
  let summary = "Run Review Changes to start"
  let generation = 0

  async function mark(path: string) {
    const matches = findings.filter(f => f.path === path)
    if (!matches.length) return
    const draft = await documents.read(path).catch(() => undefined)
    if (!draft || matches.some(f => !findings.includes(f))) return
    const lines = draft.text.split(/\r?\n/)
    for (const f of matches) f.revision ??= draft.revision
    const marks = matches.filter(f => f.revision === draft.revision && lines[f.line] === f.source)
      .map(f => ({ line: f.line, color: "purple" as const, label: "AI · " + f.message.slice(0, 34) }))
    await ui.setAnnotations({ path, revision: draft.revision, marks })
  }

  documents.onDidActivate(({ path }) => mark(path).catch(() => {}))
  async function update() {
    await ui.setAnnotations(null)
    for (const path of new Set(findings.map(f => f.path))) await mark(path).catch(() => {})
    await views.refresh("review")
  }
  commands.register("findings", { run: ctx => ctx.showView("review") })
  commands.register("clearReview", { async run() {
    generation++
    findings = []
    summary = "Review cleared"
    await update()
  } })
  commands.register("review", { run: ctx => guard(ctx, async () => {
    if (!await accounts.current("deepseek")) throw Error("Run Quackie: Set DeepSeek API key first.")
    const scope = await ctx.pick(["Staged", "Unstaged", "Unstaged with drafts"].map(label => ({ label, value: label })),
      { title: "Send tracked changes to DeepSeek for review" })
    if (!scope) return
    const token = ++generation
    const options = { path: ctx.target?.path, staged: scope === "Staged", includeDrafts: scope === "Unstaged with drafts" }
    const diff = await ctx.gitDiff(options)
    if (diff.truncated || diff.skippedDrafts || diff.patch.length > 48000)
      throw Error("Diff incomplete or over 48,000 characters. Narrow the changes first.")
    const files = locations(diff.patch, await patterns())
    if (![...files.values()].some(rows => rows.size)) throw Error("No new-side text lines available to review.")
    const result = fields(await generate(
      'Review this unified diff for concrete defects introduced by the change. Return {"findings":[{"path":"relative path without b/","line":1,"message":"problem, impact and fix"}]}. Use 1-based new-side line numbers in shown hunks only. At most 20 findings. Return an empty array if none.',
      { patch: diff.patch }, ctx.signal))
    if (!Array.isArray(result.findings) || result.findings.length > 20) throw Error("Invalid review response.")
    const next = result.findings.map((item, index) => {
      const f = fields(item), path = text(f.path)
      const line = typeof f.line === "number" ? f.line - 1 : -1
      const source = files.get(path)?.get(line)
      const message = text(f.message).replace(/\s+/g, " ").trim().slice(0, 1000)
      if (source === undefined || !message) throw Error("Review references an unknown line. Try again.")
      return { path, line, source, message, id: token + "-" + index }
    })
    const current = await ctx.gitDiff(options)
    if (token !== generation) return
    if (current.patch !== diff.patch || current.truncated || current.skippedDrafts) throw Error("Changes moved during review. Run it again.")
    findings = next
    summary = scope + " · No open findings"
    await update()
    await ctx.showView("review")
  }) })
  views.register("review", {
    buttons: () => [{ command: "review", icon: "refresh" }, { command: "clearReview", icon: "trash" }],
    async items(): Promise<ViewItem[]> {
      if (!findings.length) return [{ id: "summary", label: summary, icon: "info" }]
      return findings.map(f => ({
        id: f.id, label: f.message.slice(0, 160), note: f.path + ":" + (f.line + 1), icon: "warning", color: "purple",
        menu: [{ id: "explain", label: "Show explanation" }, { id: "fix", label: "Suggest fix with DeepSeek" },
          { id: "ask", label: "Ask Quackie" }, { id: "dismiss", label: "Dismiss" }],
      }))
    },
    async open(ctx, id) {
      const f = findings.find(f => f.id === id)
      if (f) await ctx.open(f.path, { line: f.line, character: 0 })
    },
    action: (ctx, id, action) => guard(ctx, async () => {
      const f = findings.find(f => f.id === id)
      if (!f) return
      const label = f.path + ":" + (f.line + 1)
      if (action === "explain") await ctx.showPage({ title: "Quackie review", markdown: f.message,
        actions: [{ label, path: f.path, position: { line: f.line, character: 0 } }] })
      if (action === "fix") {
        if ((await documents.active())?.path !== f.path) await ctx.open(f.path, { line: f.line, character: 0 })
        await fix(ctx, f)
      }
      if (action === "ask") await ask(ctx, { label, content: f.message + "\n" + f.source })
      if (action === "dismiss") {
        findings = findings.filter(other => other !== f)
        await update()
      }
    }),
  })
}
