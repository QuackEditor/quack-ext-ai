const leading = (line: string) => line.match(/^[ \t]*/)![0]
const closer = /^[}\])]/
const statement = /^(?:(?:return|throw|if|for|while|switch|const|let|var|def|func|class|type|import|from|raise|defer|break|continue|try|await|yield)\b|[\w$]+(?:\.[\w$]+)*\s*(?:\(|:=|=(?!=|>)))/
const braceBlock = /(?:\)|=>|\b(?:else|try|finally|do)|^(?:if|for|func|switch|class|struct|interface|enum|while|catch|fn)\b.*)\s*\{$/
const pythonBlock = /^(?:async\s+)?(?:def|class|if|elif|else|for|while|try|except|finally|with|match|case)\b.*:$/

// Hosts predating indentUnit still supply the surrounding source.
function inferUnit(lines: string[], language: string) {
  let previous = ""
  let step = 9
  for (const line of lines) {
    if (!line.trim()) continue
    const indent = leading(line)
    if (indent.startsWith("\t")) return "\t"
    const delta = Math.abs(indent.length - previous.length)
    if (delta > 1) step = Math.min(step, delta)
    previous = indent
  }
  if (step <= 8) return " ".repeat(step)
  if (language === "go") return "\t"
  return /^(python|rust|java|c#|php)$/.test(language) ? "    " : "  "
}

interface Layout {
  text: string
  replaceIndent?: boolean
  closingIndent?: string
}

// A FIM result is an insertion. Its first line may instead contain the
// indentation of an entire line, even when that whitespace already exists.
export function align(prompt: string, suffix: string, text: string, language: string, indentUnit?: string): Layout {
  const unchanged = { text }
  const python = language === "python"
  if (!python && !/^(go|javascript|typescript|jsx|tsx|rust|java|c|c\+\+|c#|php|swift|kotlin|dart|css|json)$/.test(language)) return unchanged
  const lines = prompt.split("\n")
  const left = lines.pop()!
  const right = suffix.split("\n", 1)[0]!
  const code = left.trim()
  const blank = !code
  const block = python ? pythonBlock : braceBlock
  const paired = block.test(code) && right.startsWith("}")
  if (right.trim() && !paired) return unchanged

  // Keep the contents of multiline literals and comments intact.
  const quoted = python ? /"""|'''/g : /\x60/g
  if (text.search(quoted) >= 0 || (prompt.match(quoted)?.length ?? 0) % 2 ||
      /\/\*|\*\//.test(text) || prompt.lastIndexOf("/*") > prompt.lastIndexOf("*/")) return unchanged
  const plain = code.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, "0")
  if (/["']|\/\//.test(plain) || (python && plain.includes("#"))) return unchanged

  const first = text.trimStart()
  // A call-shaped response can still finish a name: "x := a.tab" + "Row()".
  // Only infer a missing newline at a clear statement boundary.
  const complete = /[;)}\]]$/.test(code) || /(?:=|:=)\s*(?:\d+|true|false|null|nil|None)$/.test(plain)
  const next = !blank && (/^[ \t]*\n/.test(text) || (block.test(code) && !first.startsWith("}")) ||
    (complete && statement.test(first) && !/^for\s*\([^)]*$/.test(plain)))
  if (!blank && !next) {
    // When completing an expression, reuse the separator already at the caret.
    if (/[ \t.(\[]$/.test(left)) text = text.replace(/^[ \t]+/, "")
    if (!text.includes("\n")) return { text }
  }

  const unit = indentUnit || inferUnit([...lines, left, ...suffix.split("\n")], language)
  const previous = blank ? lines.reverse().find(line => line.trim()) ?? "" : left
  const opens = (s: string) => /[({\[]$/.test(s) || (python && block.test(s))
  let indent = leading(previous)
  let prev = previous.trim()
  if (blank && left && left !== indent && !opens(prev)) {
    // Between a closed block and its next sibling, both neighbors tell
    // us the right depth even if the draft already has an extra tab.
    const following = suffix.split("\n").find(line => line.trim())
    if (prev !== "}" || !following || leading(following) !== indent) indent = left
  }
  const rows = (blank || next ? text.replace(/^(?:[ \t]*\n)+/, "") : text).split("\n")
  if (rows.length > 201) return unchanged
  // In Python the model's relative indentation signals when a suite ends.
  const levels: number[] = []
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!
    if (!i && !blank && !next) {
      // The first fragment completes an expression on the current line.
      prev = (left + row).trim()
      continue
    }
    const body = row.trimStart()
    if (!body) {
      rows[i] = ""
      continue
    }
    const width = row.length - body.length
    if (opens(prev)) {
      indent += unit
      if (python && i && block.test(prev)) levels.push(width)
    }
    if (closer.test(body)) indent = indent.slice(0, -unit.length)
    if (python) {
      while (levels.length && width < levels[levels.length - 1]!) {
        levels.pop()
        indent = indent.slice(0, -unit.length)
      }
    }
    // A method chain continues one level deeper without opening a block.
    const chained = /^\??\.[a-zA-Z_$]/.test(body) && !code.startsWith(".") && !code.startsWith("?.")
    rows[i] = indent + (chained ? unit : "") + body
    prev = body.trimEnd()
  }
  let result = rows.join("\n")
  if (suffix.startsWith("\n")) result = result.trimEnd()
  if (next) result = "\n" + result
  if (blank && result.startsWith(left)) result = result.slice(left.length)
  else if (blank && left) return { text: result, replaceIndent: true }
  return { text: result, closingIndent: paired ? leading(left) : undefined }
}
