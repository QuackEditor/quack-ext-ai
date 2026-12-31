import { setWelcomeHidden } from "./peek"
import { icon } from "./icons"
import { conversation, renderCommands } from "./commands"
import { updatePicker } from "./picker"
import { renderMarkdown } from "./markdown"
import type { State, Permission } from "../src/shared"
import { post, selectSession } from "./bridge"
import { updateHistory } from "./history"

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const button = (id: string) => $<HTMLButtonElement>("#" + id)
const input = $<HTMLTextAreaElement>("textarea")
const main = $("main")
const log = $("#lines")
let state: State | undefined
let pending = ""
const drafts = new Map<number, { value: string, pending: string, sent: number, top?: number }>()
let previous = conversation([])
const articles: HTMLElement[] = []
const isPrompt = (line: typeof previous[number]) => !Array.isArray(line) && line.role === "you"

// Let tall prompts scroll up far enough to leave the reply readable.
const promptSize = new ResizeObserver(entries => {
  for (const entry of entries) {
    const prompt = entry.target as HTMLElement
    prompt.style.setProperty("--prompt-height", entry.borderBoxSize[0]!.blockSize + "px")
  }
})

for (const el of document.querySelectorAll<HTMLElement>("[data-icon]")) {
  el.replaceWith(icon(el.dataset.icon as Parameters<typeof icon>[0]))
}

const access = $("#access")
const permission = button("permission")
const menu = $("#permissions")
const modes = menu.querySelectorAll("button")
for (const mode of modes) mode.append(icon("check"))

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
    post({ type: "permission", mode: mode.value as Permission })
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
  const slash = $("#slash")
  slash.hidden = !/^\/[a-z]*$/.test(input.value)
  if (!slash.hidden) {
    const matches = ["review", "explain", "fix", "test", "plan", "refactor", "commit", "compact"]
      .map(name => "/" + name).filter(name => name.startsWith(input.value))
    slash.replaceChildren(...matches.map(name => {
      const option = document.createElement("button")
      option.type = "button"
      option.textContent = name
      option.onclick = () => { input.value = name + " "; input.focus(); resize() }
      return option
    }))
    slash.hidden = !matches.length
  }
  input.style.height = "auto"
  input.style.height = input.scrollHeight + "px"
  button("send").disabled = state?.status !== "ready" || !input.value.trim() || !!pending
}

function closeChat(target: number) {
  const draft = target === state?.key ? input.value : drafts.get(target)?.value
  post({ type: "close", target, draft: !!draft })
}

button("close").onclick = () => {
  if (state) closeChat(state.key)
}

let connectionTimer: number | undefined

window.quack.onMessage(s => {
  const switched = state?.key !== s.key
  const bottom = main.scrollHeight - main.clientHeight - main.scrollTop < 50
  const height = main.scrollHeight
  const loadingEarlier = !switched && state?.older && s.lines.length > state.lines.length &&
    s.sent === state.sent && s.status === "ready" && state.status === "ready"
  const scroll = main.scrollTop
  let sent = state?.sent
  let top: number | undefined
  if (switched) {
    if (state) {
      drafts.set(state.key, { value: input.value, pending, sent: state.sent, top: bottom ? undefined : main.scrollTop })
      const saved = drafts.get(s.key)
      input.value = saved?.value ?? ""
      pending = saved?.pending ?? ""
      sent = saved?.sent
      top = saved?.top
      showPermissions(false)
      promptSize.disconnect()
      log.replaceChildren()
      articles.length = 0
      previous = []
    }
    selectSession(s.key)
  }
  for (const key of drafts.keys()) if (!s.openKeys.includes(key)) drafts.delete(key)
  button("close").disabled = !s.closable
  updateHistory(s, closeChat)
  const follow = switched ? top === undefined : bottom || s.sent !== sent
  if (pending && (s.sent !== sent || s.error)) {
    if (s.sent !== sent && input.value === pending) input.value = ""
    pending = ""
  }
  if (switched || s.status !== state?.status || s.model !== state?.model || s.effort !== state?.effort ||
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
  if (switched || state?.status !== s.status) {
    clearTimeout(connectionTimer)
    const status = $("#status")
    status.className = s.status
    if (s.status === "connecting") {
      connectionTimer = window.setTimeout(() => status.classList.add("delayed"), 200)
    }
  }
  $("#status span").textContent = ({
    connecting: "", ready: s.models.length ? "Ready" : s.model || "Ready", working: s.approval ? "Waiting for approval" : "Working…",
    stopping: "Stopping…", offline: "Disconnected",
  })[s.status]
  $("#status").title = $("#status span").textContent!
  setWelcomeHidden(s.lines.length > 0)
  const rows = conversation(s.lines)
  // Trimming old history can shift an expanded group to a different row.
  const expanded = new Set(Array.from(log.querySelectorAll<HTMLDetailsElement>("details[open]"), d => d.dataset.group!))
  // Each turn bounds its sticky prompt. Rebuild only where turn boundaries change.
  const changed = rows.findIndex((line, i) => i < previous.length && isPrompt(line) !== isPrompt(previous[i]!))
  const keep = changed < 0 ? rows.length : changed
  while (articles.length > keep) {
    const row = articles.pop()!
    const turn = row.parentElement!
    promptSize.unobserve(row)
    row.remove()
    if (!turn.childElementCount) turn.remove()
  }
  rows.forEach((line, i) => {
    const old = i < keep ? previous[i] : undefined
    let row = articles[i]
    if (!row) {
      let turn = log.lastElementChild
      if (!turn || isPrompt(line)) {
        turn = log.appendChild(document.createElement("div"))
      }
      row = turn.appendChild(document.createElement("article"))
      articles.push(row)
    }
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
    else if (line.role === "you") {
      const attachment = /\n\n↳ ([^\n]+)$/.exec(line.text)
      const bubble = document.createElement("div")
      bubble.textContent = line.text.slice(0, attachment?.index)
      row.replaceChildren(bubble)
      promptSize.observe(row)
      if (attachment) {
        const context = document.createElement("div")
        const label = document.createElement("span")
        label.textContent = attachment[1]!
        context.className = "request-context"
        context.append(icon("clip"), label)
        bubble.append(context)
      }
    } else row.textContent = line.text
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
  button("new").disabled = !s.connected
  button("older").hidden = !s.older
  button("older").disabled = s.loading || s.status !== "ready"
  button("context").disabled = s.status !== "ready"
  if (switched || s.attachment !== state?.attachment) {
    $("#chips").replaceChildren(...s.attachments.map((label, index) => {
      const chip = document.createElement("button")
      chip.type = "button"
      chip.title = "Remove " + label
      const span = document.createElement("span")
      span.textContent = label
      chip.append(icon("clip"), span, icon("close"))
      chip.onclick = () => post({ type: "remove", index })
      return chip
    }))
  }
  button("send").hidden = s.status === "working" || s.status === "stopping"
  button("stop").hidden = !button("send").hidden
  button("stop").disabled = s.status === "stopping"
  state = s
  resize()
  if (loadingEarlier) main.scrollTop = scroll + main.scrollHeight - height
  else if (follow) main.scrollTop = main.scrollHeight
  else if (top !== undefined) main.scrollTop = top
})

button("older").onclick = () => post({ type: "older" })
for (const type of ["new", "stop", "retry", "context"] as const) {
  button(type).onclick = () => {
    post({ type })
    input.focus()
  }
}
for (const id of ["allow", "decline"]) {
  button(id).onclick = () => {
    if (state?.approval) post({ type: "decide", id: state.approval.id, allow: id === "allow" })
  }
}
for (const idea of document.querySelectorAll<HTMLButtonElement>("#ideas button")) {
  idea.onclick = () => {
    input.value = idea.textContent!.trim()
    input.focus()
    resize()
  }
}
input.oninput = event => {
  const pos = input.selectionStart
  if (event instanceof InputEvent && event.data === "@" && !event.isComposing && state?.status === "ready" && /(?:^|\s)@$/.test(input.value.slice(0, pos))) {
    input.setRangeText("", pos - 1, pos, "end")
    post({ type: "context" })
  }
  resize()
}
window.onresize = resize
input.onkeydown = e => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    sendMessage()
  }
}
// Ombrine does not reliably submit the form from Enter or a button click.
button("send").onclick = sendMessage
function sendMessage() {
  if (button("send").disabled) return
  try {
    post({ type: "send", text: input.value })
    pending = input.value
    resize()
    input.focus()
  } catch {
    $("#error").hidden = false
    $("#error span").textContent = "Message too large. Try sending a shorter prompt."
  }
}
