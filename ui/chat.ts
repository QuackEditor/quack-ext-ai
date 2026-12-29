import type { State, Action, Line } from "../src/shared"

declare global {
  interface Window {
    quack: {
      onMessage(fn: (message: State) => void): void
      postMessage(action: Action): void
    }
  }
}

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const button = (id: string) => $<HTMLButtonElement>("#" + id)
const input = $<HTMLTextAreaElement>("textarea")
const main = $("main")
const log = $("#lines")
let state: State | undefined
let pending = ""

// Model output stays text. Only create a few explicit formatting elements.
function render(row: HTMLElement, line: Line) {
  row.replaceChildren()
  row.className = line.role
  if (line.role !== "codex") {
    row.textContent = line.text
    return
  }
  const fence = String.fromCharCode(96).repeat(3)
  line.text.split(fence).forEach((part, i) => {
    if (i % 2) {
      const pre = document.createElement("pre")
      pre.textContent = part.replace(/^[\w+#.-]*\n/, "").trimEnd()
      row.append(pre)
    } else {
      for (const piece of part.split(/(\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*)/)) {
        const n = piece.startsWith("**") && piece.endsWith("**") ? 2 :
          piece.startsWith("\x60") && piece.endsWith("\x60") ? 1 : 0
        if (!n) row.append(piece)
        else {
          const el = document.createElement(n === 1 ? "code" : "strong")
          el.textContent = piece.slice(n, -n)
          row.append(el)
        }
      }
    }
  })
}

function resize() {
  input.style.height = "auto"
  input.style.height = input.scrollHeight + "px"
  button("send").disabled = state?.status !== "ready" || !input.value.trim() || !!pending
}

window.quack.onMessage(s => {
  const follow = main.scrollHeight - main.clientHeight - main.scrollTop < 50 || s.sent !== state?.sent
  if (pending && (s.sent !== state?.sent || s.error)) {
    if (s.sent !== state?.sent && input.value === pending) input.value = ""
    pending = ""
  }
  $("#status").className = s.status
  $("#status span").textContent = ({
    connecting: "Connecting…", ready: s.model || "Ready", working: s.approval ? "Waiting for approval" : "Working…",
    stopping: "Stopping…", offline: "Disconnected",
  })[s.status]
  $("#welcome").hidden = s.lines.length > 0
  while (log.children.length > s.lines.length) log.lastElementChild!.remove()
  s.lines.forEach((line, i) => {
    const old = state?.lines[i]
    if (old?.role === line.role && old.text === line.text) return
    const row = log.children[i] as HTMLElement || log.appendChild(document.createElement("article"))
    render(row, line)
  })
  $("#approval").hidden = !s.approval
  if (s.approval) {
    $("#approval strong").textContent = s.approval.label
    $("#approval pre").textContent = s.approval.detail
  }
  $("#error").hidden = !s.error
  $("#error span").textContent = s.error
  button("retry").hidden = s.status !== "offline"
  button("new").disabled = button("attach").disabled = s.status !== "ready"
  button("clear").hidden = !s.attachment
  button("clear").textContent = s.attachment + "  ×"
  button("send").hidden = s.status === "working" || s.status === "stopping"
  button("stop").hidden = !button("send").hidden
  button("stop").disabled = s.status === "stopping"
  state = s
  resize()
  if (follow) main.scrollTop = main.scrollHeight
})

for (const type of ["new", "stop", "retry", "attach", "clear"] as const) {
  button(type).onclick = () => {
    window.quack.postMessage({ type })
    input.focus()
  }
}
for (const id of ["allow", "decline"]) {
  button(id).onclick = () => {
    if (state?.approval) window.quack.postMessage({ type: "decide", id: state.approval.id, allow: id === "allow" })
  }
}
for (const idea of document.querySelectorAll<HTMLButtonElement>("#ideas button")) {
  idea.onclick = () => {
    input.value = idea.textContent!.trim()
    input.focus()
    resize()
  }
}
input.oninput = resize
window.onresize = resize
input.onkeydown = e => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    input.form!.requestSubmit()
  }
}
input.form!.onsubmit = e => {
  e.preventDefault()
  if (button("send").disabled) return
  try {
    window.quack.postMessage({ type: "send", text: input.value })
    pending = input.value
    resize()
    input.focus()
  } catch {
    $("#error").hidden = false
    $("#error span").textContent = "Message too large. Try sending a shorter prompt."
  }
}
