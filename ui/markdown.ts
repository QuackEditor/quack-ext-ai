import { post } from "./bridge"
import { Lexer, type Token, type MarkedToken } from "marked"
import { projectLink } from "../src/link"

// A closing delimiter or reference definition can change earlier tokens.
// Re-lex the changed answer, but reuse matching DOM nodes so streaming doesn't
// reset focus, text selection or horizontal scrolling in code blocks.
function draw(parent: HTMLElement, tokens: Token[], cwd: string) {
  let index = 0
  function node(tag: string) {
    const current = parent.childNodes[index++]
    if (current instanceof HTMLElement && current.localName === tag) return current
    const el = document.createElement(tag)
    if (current) current.replaceWith(el)
    else parent.append(el)
    return el
  }
  function text(value: string) {
    const current = parent.childNodes[index++]
    if (current instanceof Text) {
      if (current.data !== value) current.data = value
    } else if (current) current.replaceWith(value)
    else parent.append(value)
  }

  // Only built-in tokens. Never insert model HTML or load remote resources.
  function render(t: MarkedToken) {
    switch (t.type) {
      case "space": case "def": break
      case "hr": case "br": node(t.type); break
      case "heading": draw(node("h" + t.depth), t.tokens, cwd); break
      case "paragraph": draw(node("p"), t.tokens, cwd); break
      case "list_item": draw(node("li"), t.tokens, cwd); break
      case "blockquote": case "em": case "strong": case "del":
        draw(node(t.type), t.tokens, cwd)
        break
      case "list": {
        const list = node(t.ordered ? "ol" : "ul")
        if (list instanceof HTMLOListElement && list.start !== t.start) list.start = t.start || 1
        draw(list, t.items, cwd)
        break
      }
      case "checkbox": text(t.checked ? "☑ " : "☐ "); break
      case "table": {
        const table = node("table") as HTMLTableElement
        const rows = [t.header, ...t.rows]
        while (table.rows.length > rows.length) table.deleteRow(-1)
        rows.forEach((cells, i) => {
          const row = table.rows[i] || table.insertRow()
          while (row.cells.length > cells.length) row.deleteCell(-1)
          cells.forEach((cell, j) => {
            const el = row.cells[j] || row.appendChild(document.createElement(i ? "td" : "th"))
            el.style.textAlign = cell.align || "left"
            draw(el, cell.tokens, cwd)
          })
        })
        break
      }
      case "code": case "codespan": {
        const el = node(t.type === "code" ? "pre" : "code")
        if (el.textContent !== t.text) el.textContent = t.text
        break
      }
      case "link": {
        const target = projectLink(t.href, cwd)
        if (!target) {
          t.tokens.forEach(token => render(token as MarkedToken))
          if (t.text !== t.href) text(" (" + t.href + ")")
          break
        }
        const link = node("button")
        link.title = target.path
        link.onclick = () => post({ type: "open", href: t.href })
        draw(link, t.tokens, cwd)
        break
      }
      case "text":
        if (t.tokens) t.tokens.forEach(token => render(token as MarkedToken))
        else text(t.text)
        break
      case "html": case "image": case "escape": text(t.text); break
    }
  }
  for (const token of tokens) render(token as MarkedToken)
  while (parent.childNodes.length > index) parent.lastChild!.remove()
}

export function renderMarkdown(row: HTMLElement, source: string, cwd: string) {
  try {
    draw(row, Lexer.lex(source), cwd)
  } catch {
    // A pathological nesting depth must not block chat controls.
    row.textContent = source
  }
}
