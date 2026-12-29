import type { InlineHint, InlineHintContext, InlineHintLines, Position } from "quack"
import { align } from "./indent"

// Keep complete lines nearest the cursor. Bound even single-line generated files.
export interface Frame {
  line: number
  left: string
  right: string
  before: string[]
  after: string[]
}

// Budget each side separately so a long prefix never crowds out the suffix.
const charactersPerSide = 16_000

function nearby(lines: readonly string[], budget: number, reverse: boolean): string[] {
  const result: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[reverse ? lines.length - 1 - i : i]!
    budget -= line.length + 1
    if (budget < 0) break
    result.push(line)
  }
  return reverse ? result.reverse() : result
}

export function frame(ctx: InlineHintContext, data: InlineHintLines): Frame | undefined {
  const { beforeCursor: left, afterCursor: right } = data
  if (left.length !== ctx.position.character || left.length + right.length > 2000) return
  return {
    line: ctx.position.line, left, right,
    before: nearby(data.beforeLines, charactersPerSide - left.length, true),
    after: nearby(data.afterLines, charactersPerSide - right.length, false),
  }
}

function lines(f: Frame) {
  return [...f.before, f.left + f.right, ...f.after]
}

function at(f: Frame, line: number) {
  if (line === f.line) return f.left + f.right
  if (line < f.line) return f.before[f.before.length + line - f.line]
  return f.after[line - f.line - 1]
}

export interface Change {
  from: string
  to: string
  line: number
}

const word = /[a-zA-Z_$][a-zA-Z0-9_$]*/g
const has = (text: string, name: string) => text.match(word)?.includes(name) ?? false

// Detect a rename or a new leading argument, e.g. load(a) → load(ctx, a).
// Do not send the old snapshot to the model. Both anchors must still appear
// in the current window before we can use this evidence.
function changed(a: string, b: string, line: number): Change | undefined {
  const match = b.match(/^(.*?\b[A-Za-z_$][\w$]*\()([A-Za-z_$][\w$]*,\s*)/)
  if (match && a === match[1]! + b.slice(match[0].length)) {
    const from = match[1]!.match(/[\w$]+\($/)![0]
    return { from, to: from + match[2]!, line }
  }
  const old = a.match(word) ?? [], current = b.match(word) ?? []
  if (old.length !== current.length || a.replace(word, "#") !== b.replace(word, "#")) return
  const i = old.findIndex((value, i) => value !== current[i])
  if (i < 0) return
  const from = old[i]!, to = current[i]!
  if (from.length < 2 || to.length < 2) return
  if (a.replace(word, v => v === from ? to : v) === b) return { from, to, line }
}

function contains(line: string, anchor: string) {
  if (!anchor.includes("(")) return has(line, anchor)
  const index = line.indexOf(anchor)
  return index === 0 || (index > 0 && !/[\w$]/.test(line[index - 1]!))
}

function related(line: string, change: Change) {
  return contains(line, change.from) && !contains(line, change.to) && !/^\s*(\/\/|#|\*)/.test(line)
}

export function recentChange(prev: Frame, now: Frame): Change | undefined {
  let found: Change | undefined
  for (let n = Math.max(0, now.line - 12); n <= now.line + 12; n++) {
    const a = at(prev, n), b = at(now, n)
    if (!a || !b || a === b || a.length > 500 || b.length > 500) continue
    const change = changed(a, b, n)
    if (!change) continue
    if (found && (found.from !== change.from || found.to !== change.to)) return
    found = change
  }
  return found
}

export interface Gap {
  kind: "fill"
  prompt: string
  suffix: string
  remove: string
}

export interface Rewrite {
  kind: "edit"
  before: string
  code: string
  after: string
  first: number
  change?: Change
}

// A freshly edited return immediately after a one-use binding is a
// candidate for a two-line rewrite. Keep the receiver and its arguments.
function directReturn(binding: string, statement: string): string | undefined {
  // Plain assignment may update external state even when its value is returned.
  const match = binding.match(/^(\s*)(?:(?:let|const|var)\s+(\w+)\s*=|(\w+)\s*:=)\s*([\w.]+\([^();]*\));?$/)
  if (!match) return
  const [, indent, declared, short, call] = match
  const name = declared ?? short
  const prefix = indent + "return " + name
  if (!statement.startsWith(prefix)) return
  const tail = statement.slice(prefix.length)
  if (!/^(?:\.\w+)*;?$/.test(tail)) return
  return indent + "return " + call + tail
}

export function route(f: Frame, change?: Change, previous?: Frame): Gap | Rewrite {
  const current = f.left + f.right
  if (change && change.line !== f.line && Math.abs(change.line - f.line) <= 12 &&
      contains(at(f, change.line) ?? "", change.to) && related(current, change)) {
    const all = lines(f)
    const cursor = f.before.length
    let start = cursor, end = cursor
    while (start > 0 && cursor - start < 2 && related(all[start - 1]!, change)) start--
    while (end + 1 < all.length && end - cursor < 2 && related(all[end + 1]!, change)) end++
    const code = all.slice(start, end + 1).join("\n")
    if (code.length <= 1600) {
      return {
        kind: "edit", change, first: f.line - (cursor - start), code,
        before: all.slice(0, start).join("\n"), after: all.slice(end + 1).join("\n"),
      }
    }
  }
  const binding = f.before.at(-1)
  if (previous && binding && at(previous, f.line - 1) === binding &&
      at(previous, f.line) !== current && f.right.trim() === "" && directReturn(binding, current)) {
    return {
      kind: "edit", before: f.before.slice(0, -1).join("\n"),
      code: binding + "\n" + current, after: f.after.join("\n"), first: f.line - 1,
    }
  }
  // An unfinished identifier can extend to the right of the caret.
  const remove = /[a-zA-Z_$][\w$]+$/.test(f.left) ? f.right.match(/^[\w$]+/)?.[0] ?? "" : ""
  return {
    kind: "fill", remove,
    prompt: [...f.before, f.left].join("\n"),
    suffix: [f.right.slice(remove.length), ...f.after].join("\n"),
  }
}

export function reusable(prev: Frame, f: Frame, suggestion: string): string | undefined {
  if (prev.line !== f.line || !f.left.startsWith(prev.left) || prev.right !== f.right ||
      prev.before.join("\n") !== f.before.join("\n") || prev.after.join("\n") !== f.after.join("\n")) return
  const typed = f.left.slice(prev.left.length)
  if (suggestion.startsWith(typed)) return suggestion.slice(typed.length)
}

function clean(s: string) {
  return !!s.trim() && s.length <= 4096 && !/[\r\0]|^\s*\x60\x60\x60/m.test(s)
}

export function fill(gap: Gap, text: string, ctx: Pick<InlineHintContext, "position" | "language" | "indentUnit">): InlineHint | undefined {
  text = text.replace(/\r\n/g, "\n")
  if (!clean(text) || /^\s*(?:here(?:'s| is) (?:a|the|your)|sure[,!])/i.test(text)) return
  const line = gap.prompt.slice(gap.prompt.lastIndexOf("\n") + 1)
  if (line.trim().length >= 3 && text.startsWith(line)) text = text.slice(line.length)
  const caret = ctx.position
  const layout = align(gap.prompt, gap.suffix, text, ctx.language, ctx.indentUnit)
  text = layout.text
  // Strip only exact overlap with code already to the right, including
  // paired delimiters and duplicated lines at the end of a block.
  for (let n = Math.min(text.length, gap.suffix.length, 1024); n > 0; n--) {
    const tail = gap.suffix.slice(0, n)
    if (text.endsWith(tail) && tail.trim() &&
        (/^[()[\]{};,'"\s]+$/.test(tail) || n === gap.suffix.length || gap.suffix[n] === "\n")) {
      const prefix = text.slice(0, -n)
      // call(|) + inner() needs both closing parentheses.
      if (["()", "[]", "{}"].some(pair => {
        const open = pair[0]!, close = pair[1]!
        return tail.split(close).length > tail.split(open).length &&
          prefix.split(open).length > prefix.split(close).length
      })) break
      text = prefix
      break
    }
  }
  if (!clean(text) || text === gap.remove || text === line.trim()) return
  if (layout.replaceIndent) {
    return { text, range: { start: { line: caret.line, character: 0 }, end: caret } }
  }
  if (layout.closingIndent !== undefined && text.startsWith("\n")) {
    text = text.trimEnd() + "\n" + layout.closingIndent
  }
  if (!gap.remove) return { text }
  if (text.endsWith(gap.remove)) {
    const inserted = text.slice(0, -gap.remove.length)
    return inserted.trim() ? { text: inserted } : undefined
  }
  if (!/^[\w$]+$/.test(text)) return
  const name = line.match(/[\w$]+$/)?.[0] ?? ""
  const known = has(gap.prompt + "\n" + gap.suffix, name + text)
  if (!known && !(gap.remove.length === 2 && text === gap.remove[1]! + gap.remove[0]!)) return
  return { text, range: { start: caret, end: { line: caret.line, character: caret.character + gap.remove.length } } }
}

export function rewrite(edit: Rewrite, code: string, caret: Position): InlineHint | undefined {
  code = code.replace(/\r\n/g, "\n")
  if (!clean(code) || code === edit.code || code.length > edit.code.length * 2 + 120) return
  const old = edit.code.split("\n"), next = code.split("\n")
  // Only accept a single contiguous group of related changes at the cursor.
  // Never replace a line the model simply repeated as surrounding context.
  let start = 0, end = old.length, stop = next.length
  while (start < end && old[start] === next[start]) start++
  while (end > start && stop > start && old[end - 1] === next[stop - 1]) { end--; stop-- }
  if (start >= stop || caret.line < edit.first + start || caret.line >= edit.first + end) return
  const removed = old.slice(start, end), added = next.slice(start, stop)
  const change = edit.change
  if (change) {
    const { from, to } = change
    if (added.length !== removed.length || !removed.every((source, i) => {
      const result = added[i]!
      if (!related(source, change) || !contains(result, to)) return false
      // Keep unrelated calls, arguments, indentation and comments intact.
      if (from.endsWith("(")) return result.replace(to, from) === source
      return source.replace(word, v => v === from ? to : v) === result
    })) return
  } else if (old.length !== 2 || code !== directReturn(old[0]!, old[1]!)) return
  return {
    text: added.join("\n"),
    range: {
      start: { line: edit.first + start, character: 0 },
      end: { line: edit.first + end - 1, character: old[end - 1]!.length },
    },
  }
}
