import { conversation, renderCommands } from "./commands"
import { updatePicker } from "./picker"
import { renderMarkdown } from "./markdown"
import type { State, Action, Permission } from "../src/shared"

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
let previous = conversation([])

const access = $("#access")
const permission = button("permission")
const menu = $("#permissions")
const modes = menu.querySelectorAll("button")

function showPermissions(open: boolean) {
  menu.hidden = !open
  permission.setAttribute("aria-expanded", String(open))
  if (open) menu.querySelector<HTMLButtonElement>("[aria-pressed=true]")?.focus({ preventScroll: true })
}
permission.onclick = () => showPermissions(!!menu.hidden)
for (const mode of modes) {
  mode.onclick = () => {
    showPermissions(false)
    permission.focus()
    window.quack.postMessage({ type: "permission", mode: mode.value as Permission })
  }
}
access.onkeydown = event => {
  if (event.key === "Escape") {
    showPermissions(false)
    permission.focus()
  }
}
function dismissPermissions(event: Event) {
  if (!menu.hidden && !access.contains(event.target as Node)) showPermissions(false)
}
document.addEventListener("pointerdown", dismissPermissions)
document.addEventListener("focusin", dismissPermissions)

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
  if (s.status !== state?.status || s.model !== state?.model || s.effort !== state?.effort ||
      s.models.length !== state?.models.length || s.favorites.length !== state?.favorites.length ||
      s.favorites.some((p, i) => p.model !== state?.favorites[i]?.model || p.effort !== state?.favorites[i]?.effort)) updatePicker(s)
  permission.disabled = s.status !== "ready"
  if (permission.disabled) showPermissions(false)
  if (s.permission !== state?.permission) {
    permission.value = s.permission
    for (const mode of modes) {
      mode.setAttribute("aria-pressed", String(mode.value === s.permission))
      if (mode.value === s.permission) {
        const label = mode.firstChild!.textContent!
        permission.title = label
        permission.setAttribute("aria-label", "Chat permissions, " + label)
        $("#permission span").textContent = label
      }
    }
  }
  $("#status").className = s.status
  $("#status span").textContent = ({
    connecting: "Connecting…", ready: s.models.length ? "Ready" : s.model || "Ready", working: s.approval ? "Waiting for approval" : "Working…",
    stopping: "Stopping…", offline: "Disconnected",
  })[s.status]
  $("#welcome").hidden = s.lines.length > 0
  const rows = conversation(s.lines)
  // Trimming old history can shift an expanded group to a different row.
  const expanded = new Set(Array.from(log.querySelectorAll<HTMLDetailsElement>("details[open]"), d => d.dataset.group!))
  while (log.children.length > rows.length) log.lastElementChild!.remove()
  rows.forEach((line, i) => {
    const old = previous[i]
    const row = log.children[i] as HTMLElement || log.appendChild(document.createElement("article"))
    if (Array.isArray(line)) {
      if (Array.isArray(old) && old.length === line.length && line.every((c, j) =>
        c.group === old[j]!.group && c.text === old[j]!.text && c.status === old[j]!.status &&
        c.exitCode === old[j]!.exitCode)) return
      row.className = "commands"
      renderCommands(row, line, expanded)
      return
    }
    if (old && !Array.isArray(old) && old.role === line.role && old.text === line.text) return
    row.className = line.role
    if (line.role === "codex") renderMarkdown(row, line.text, s.cwd)
    else row.textContent = line.text
  })
  previous = rows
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
