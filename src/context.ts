import { commands, documents, project, storage, ui, type CommandContext } from "quack"
import { fields, text } from "./wire"

export type Attachment = { label: string, content: string }
export type Ask = (ctx: CommandContext, attachment: Attachment) => Promise<void>

// WebProcess accepts 1 MiB per JSON line. Reserve 128 KiB for the prompt,
// project instructions, model settings and protocol envelope.
const attachmentBudget = 896 * 1024
const sizes = new WeakMap<Attachment, number>()

function size(part: Attachment) {
  const cached = sizes.get(part)
  if (cached !== undefined) return cached
  // Count UTF-8 bytes after JSON quoting and Go's HTML escaping. Include
  // the label and separators used when composing a multi-file prompt.
  const value = JSON.stringify(part.label + "\n" + part.content + "\n\n")
  let bytes = value.length - 2
  for (let i = 0; i < value.length && bytes <= attachmentBudget; i++) {
    const c = value.charCodeAt(i)
    if (c === 38 || c === 60 || c === 62 || c === 0x2028 || c === 0x2029) bytes += 5
    else if (c >= 0xd800 && c <= 0xdbff) { bytes += 2; i++ }
    else if (c >= 0x800) bytes += 2
    else if (c >= 0x80) bytes++
  }
  sizes.set(part, bytes)
  return bytes
}

export function checkAttachments(parts: Attachment[]) {
  if (parts.length > 8) throw Error("Attach up to eight items.")
  let remaining = attachmentBudget
  for (const part of parts) {
    remaining -= size(part)
    if (remaining < 0) throw Error(part.label + " exceeds the remaining attachment space. Attach a selection or remove other items (896 KiB encoded total).")
  }
}

export async function active() {
  const doc = await documents.active()
  if (!doc) throw Error("Open a named text document first.")
  return doc
}

async function file(ctx: CommandContext, path: string): Promise<Attachment> {
  const tabs = await ctx.listTabs()
  const tab = tabs.items.find(t => t.path === path)
  if ((tab && !tab.loaded && tab.dirty) || (!tab && tabs.truncated)) throw Error("Open this file first to include its draft.")
  const content = tab?.loaded ? (await documents.read(path)).text : await project.readFile(path)
  return { label: path, content }
}

export async function selection(ctx: CommandContext) {
  const content = (await ctx.readSelections().catch(() => [])).filter(Boolean).join("\n")
  if (!content) throw Error("Select text in the editor with Quackie docked on the right.")
  return { label: "Selection · " + content.length + " chars", content }
}

export async function target(ctx: CommandContext) {
  const t = ctx.target
  if (t?.kind === "selection") {
    const part = await selection(ctx)
    const doc = await documents.active().catch(() => null)
    return { ...part, label: t.path + (doc ? ":" + (doc.selection.start.line + 1) : "") }
  }
  if (t?.kind === "folder") return { label: "Folder", content: t.path || "." }
  if (t?.kind === "file" || t?.kind === "tab") return file(ctx, t.path)
  const doc = await active()
  if (doc.selections.some(r => r.start.line !== r.end.line || r.start.character !== r.end.character)) {
    const part = await selection(ctx)
    return { ...part, label: doc.path + ":" + (doc.selection.start.line + 1) }
  }
  return file(ctx, doc.path)
}

export async function context(ctx: CommandContext): Promise<Attachment[]> {
  const kind = await ctx.pick(["Current file", "Selection", "Open tabs", "Symbol", "Problems", "Staged changes",
    "Unstaged changes", "Changes with drafts", "Project file", "Search text"].map(label => ({ label, value: label })),
    { title: "Attach to Quackie" })
  if (!kind) return []
  if (kind === "Selection") return [await selection(ctx)]
  if (kind === "Current file") return [await file(ctx, (await active()).path)]
  if (kind === "Open tabs") {
    const paths = await ctx.pickMany((await ctx.listTabs()).items.map(t => ({ label: t.path, note: t.dirty ? "Draft" : "", value: t.path })))
    if (!paths?.length) return []
    if (paths.length > 8) throw Error("Choose up to eight tabs.")
    const parts: Attachment[] = []
    for (const path of paths) {
      parts.push(await file(ctx, path))
      checkAttachments(parts)
    }
    return parts
  }
  if (kind === "Symbol") {
    const doc = await active()
    const symbols = (await ctx.symbols()).items
    const symbol = await ctx.pick(symbols.map(s => ({ label: s.name, note: "Line " + (s.line + 1), value: s })))
    if (!symbol) return []
    const draft = await documents.read(doc.path)
    if (draft.revision !== doc.revision) throw Error("The draft changed. Pick the symbol again.")
    const end = symbols.find(s => s.line > symbol.line)?.line
    return [{ label: doc.path + ":" + (symbol.line + 1) + " " + symbol.name, content: draft.text.split("\n").slice(symbol.line, end).join("\n") }]
  }
  if (kind === "Problems") {
    const problems = (await ctx.diagnostics()).items
    if (!problems.length) throw Error("No problems reported.")
    const picked = await ctx.pickMany(problems.map(p => {
      const note = p.path + ":" + (p.position.line + 1)
      return { label: p.message.replace(/\s+/g, " "), note, value: note + " " + p.message }
    }))
    return picked?.length ? [{ label: "Problems · " + picked.length, content: picked.join("\n") }] : []
  }
  if (kind === "Search text" || kind === "Project file") {
    const query = await ctx.prompt({ title: kind })
    if (query === undefined) return []
    if (kind === "Project file") {
      const path = await ctx.pick((await ctx.findFiles(query)).items.map(value => ({ label: value, value })))
      return path ? [await file(ctx, path)] : []
    }
    if (!query) return []
    const hits = await ctx.searchText(query, { includeDrafts: true })
    const picked = await ctx.pickMany(hits.items.map(h => {
      const note = h.path + ":" + (h.line + 1)
      return { label: h.excerpt, note, value: note + " " + h.excerpt }
    }))
    return picked?.length ? [{ label: "Search · " + query, content: picked.join("\n") }] : []
  }
  const diff = await ctx.gitDiff({ staged: kind === "Staged changes", includeDrafts: kind === "Changes with drafts" })
  if (diff.truncated || diff.skippedDrafts) throw Error("Incomplete diff. Attach a file or selection instead.")
  if (!diff.patch) throw Error("No tracked changes.")
  return [{ label: kind, content: diff.patch }]
}

const shortcuts = new Map([
  ["review", "Review the changes for concrete bugs. Cite files and lines. Do not edit."],
  ["fix", "Diagnose and fix the reported problem. Verify the fix."],
  ["explain", "Explain how this code works and its important edge cases."],
  ["test", "Write focused tests following project conventions."],
  ["commit", "Read the staged diff and draft a semantic commit message. Do not commit."],
  ["refactor", "Refactor this code while preserving behavior."],
  ["plan", "Give a concrete implementation plan without editing files."],
  ["compact", "Summarize this conversation for a fresh chat, including decisions and remaining work."],
])

async function custom() {
  return new Map(Object.entries(fields(await storage.project.get("chat.prompts"))).map(([k, v]) => [k, text(v)]))
}

export async function expand(prompt: string) {
  const match = /^\/([\w-]+)(?:\s|$)/.exec(prompt)
  const instruction = match && (shortcuts.get(match[1]!) ?? (await custom()).get(match[1]!))
  const rules = text(await storage.project.get("chat.instructions"))
  const extra = [instruction, rules].filter(Boolean).join("\n")
  return extra ? prompt + "\n\nQuackie instructions:\n" + extra : prompt
}

export async function cue(sound: "completion" | "warning" | "notification") {
  try {
    if (await storage.project.get("chat.sounds") === true) await ui.playSound(sound)
  } catch { /* Audio is optional. */ }
}

export function registerSettings() {
  commands.register("sounds", { async run() {
    const enabled = await storage.project.get("chat.sounds") !== true
    await storage.project.set("chat.sounds", enabled)
    await ui.notify("Chat sounds " + (enabled ? "on" : "off"))
  } })
  commands.register("instructions", { async run(ctx) {
    const value = await ctx.prompt({ title: "Instructions for every chat message in this project", value: text(await storage.project.get("chat.instructions")) })
    if (value !== undefined) await storage.project.set("chat.instructions", value.trim())
  } })
  commands.register("prompts", { async run(ctx) {
    const prompts = await custom()
    const choice = await ctx.pick([{ label: "Add command", value: "" }, ...Array.from(prompts.keys(), value => ({ label: "/" + value, value }))])
    if (choice === undefined) return
    const name = choice || (await ctx.prompt({ title: "Command name without /" }))?.trim()
    if (!name) return
    if (!/^[a-z][\w-]{0,31}$/.test(name) || shortcuts.has(name)) return ui.notify("Choose a short, unused command name.", "warning")
    const body = await ctx.prompt({ title: "/" + name + " · Empty to remove", value: prompts.get(name) })
    if (body === undefined) return
    if (body.trim()) prompts.set(name, body.trim())
    else prompts.delete(name)
    await storage.project.set("chat.prompts", Object.fromEntries(prompts))
  } })
}
