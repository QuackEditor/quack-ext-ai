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
  cursor?: Position // within a general Next Edit region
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

// Stop before the next declaration or the end of the enclosing block.
// Context outside this small window stays read-only.
function following(f: Frame) {
  const result: string[] = []
  let size = f.left.length + f.right.length
  const indent = f.left.match(/^[ \t]*/)![0].length
  for (const line of f.after.slice(0, 8)) {
    size += line.length + 1
    if (size > 1600 || /^(?:(?:export|pub|async)\s+)*(?:func|fn|def|function|class|type|package|import)\b/.test(line)) break
    if (/^\s*}/.test(line) && line.length - line.trimStart().length <= indent) break
    result.push(line)
  }
  while (result.length && !result.at(-1)!.trim()) result.pop()
  return result
}

export function route(f: Frame, change?: Change, previous?: Frame, manual = false): Gap | Rewrite {
  const current = f.left + f.right
  const below = following(f)
  if (change && Math.abs(change.line - f.line) <= 12 && contains(at(f, change.line) ?? "", change.to)) {
    const all = lines(f)
    const cursor = f.before.length
    // The edit that caused the prediction usually leaves the cursor on
    // the already corrected line. Find the next uses without moving it.
    let start = change.line !== f.line && related(current, change) ? cursor : -1
    let end = start
    for (let i = 0; i < below.length; i++) {
      if (!related(below[i]!, change)) continue
      end = cursor + i + 1
      if (start < 0) start = end
    }
    if (start >= 0) {
      if (start === cursor) {
        while (start > 0 && cursor - start < 2 && related(all[start - 1]!, change)) start--
      }
      const code = all.slice(start, end + 1).join("\n")
      if (code.length <= 1600) {
        return {
          kind: "edit", change, first: f.line + start - cursor, code,
          before: all.slice(0, start).join("\n"), after: all.slice(end + 1).join("\n"),
        }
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
  // At a statement boundary the next step can be a rewrite or a simple
  // insertion. Ask for either in one request. Partial words still use FIM.
  const bindingName = /[\w$]$/.test(f.left) && /^\s*(?::=|=(?!=|>))\s*\S/.test(f.right)
  const left = f.left.trimEnd()
  const blank = !current.trim()
  const boundary = blank || /[;):{}\]]$/.test(left) || /=\s*(?:\d+|true|false|null|nil|None)$/.test(left) ||
    (manual && /=\s*[\w.]+$/.test(left))
  const changedHere = previous && at(previous, f.line) !== undefined && at(previous, f.line) !== current
  const betweenLines = blank && f.before.some(line => line.trim())
  const atBoundary = !f.right.trim() && boundary && (manual || changedHere || betweenLines || /[{:]$/.test(left))
  if ((bindingName || atBoundary) && below.some(line => /[a-zA-Z_$]/.test(line))) {
    return {
      kind: "edit", cursor: { line: 0, character: f.left.length }, first: f.line,
      before: f.before.join("\n"), code: [current, ...below].join("\n"),
      after: f.after.slice(below.length).join("\n"),
    }
  }
  return gapAt(f)
}

export function gapAt(f: Frame): Gap {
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
  // Strip unchanged context at both ends before validating the replacement.
  let start = 0, end = old.length, stop = next.length
  while (start < end && old[start] === next[start]) start++
  while (end > start && stop > start && old[end - 1] === next[stop - 1]) { end--; stop-- }
  if (start >= stop || start >= end || caret.line >= edit.first + end) return
  const removed = old.slice(start, end), added = next.slice(start, stop)
  const change = edit.change
  if (change) {
    const { from, to } = change
    if (added.length !== removed.length || !removed.every((source, i) => {
      const result = added[i]!
      if (source === result) return true
      if (!related(source, change) || !contains(result, to)) return false
      // Keep unrelated calls, arguments, indentation and comments intact.
      if (from.endsWith("(")) return result.replace(to, from) === source
      return source.replace(word, v => v === from ? to : v) === result
    })) return
  } else if (edit.cursor) {
    // Reject unrelated output and wholesale deletion. A rewrite must
    // retain some code from the changed region and stay close to the caret.
    if (added.length > removed.length + 6 || !added.join("").trim()) return
    const names = new Set(added.join("\n").match(word)?.filter(name => !/^(?:if|else|return|var|let|const|true|false|nil|null)$/.test(name)))
    const retained = (line: string) => line.match(word)?.some(name => names.has(name))
    if (!removed.some(retained)) return
    if (added.length < removed.length && removed.some(line => /[a-zA-Z_$]/.test(line) && !retained(line))) return
  } else if (old.length !== 2 || code !== directReturn(old[0]!, old[1]!)) return
  // The host requires the range to touch the caret. Carry the intervening
  // text through verbatim, including the rest of a partially edited line.
  const line = edit.first + start
  let text = added.join("\n")
  if (line > caret.line) {
    const prefix = [...edit.before.split("\n"), ...old.slice(0, start)].slice(caret.line - line)
    text = prefix.join("\n").slice(caret.character) + "\n" + text
  }
  return {
    text,
    range: {
      start: line > caret.line ? caret : { line, character: 0 },
      end: { line: edit.first + end - 1, character: old[end - 1]!.length },
    },
  }
}
