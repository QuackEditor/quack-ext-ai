import { icon } from "./icons"
import { pageSize, type State, type SessionRow } from "../src/shared"
import { post } from "./bridge"

const element = (id: string) => document.getElementById(id)!
const toggle = element("history") as HTMLButtonElement
const panel = element("sessions")
const search = element("search") as HTMLInputElement
const archive = element("archived")
const list = element("results")
const back = element("back") as HTMLButtonElement
const next = element("next") as HTMLButtonElement
let archived = false
let offset = 0
let previous = ""

function filter(start = 0) {
  post({ type: "search", query: search.value, archived, offset: start })
}
function show(open: boolean) {
  panel.hidden = !open
  toggle.setAttribute("aria-expanded", String(open))
  if (open) {
    if (archived || search.value || offset) {
      archived = false
      search.value = ""
      archive.setAttribute("aria-pressed", "false")
      filter()
    }
    search.focus()
    search.select()
  }
}
toggle.onclick = () => show(!!panel.hidden)
archive.onclick = () => {
  archived = !archived
  archive.setAttribute("aria-pressed", String(archived))
  filter()
}
search.oninput = () => filter()
back.onclick = () => filter(offset - pageSize)
next.onclick = () => filter(offset + pageSize)
panel.onkeydown = event => {
  if (event.key === "Escape") {
    show(false)
    toggle.focus()
  }
}
function dismiss(event: Event) {
  if (!panel.hidden && !panel.contains(event.target as Node) && !toggle.contains(event.target as Node)) show(false)
}
document.addEventListener("pointerdown", dismiss)
document.addEventListener("focusin", dismiss)

function age(updated: number) {
  const minutes = Math.floor((Date.now() - updated) / 60000)
  if (minutes < 1) return "now"
  if (minutes < 60) return minutes + "m"
  if (minutes < 1440) return Math.floor(minutes / 60) + "h"
  return Math.floor(minutes / 1440) + "d"
}

function row(entry: SessionRow, current: boolean, close: (key: number) => void) {
  const container = document.createElement("div")
  container.className = "chat-row"
  const open = document.createElement("button")
  open.className = entry.status
  open.setAttribute("aria-current", String(current))
  const status = document.createElement("span")
  const label = document.createElement("span")
  const time = document.createElement("time")
  time.textContent = age(entry.updated)
  time.title = new Date(entry.updated).toLocaleString()
  status.className = "chat-state"
  if (entry.status === "approval" || entry.status === "failed") status.append(icon("alert"))
  else if (entry.status === "working") status.classList.add("spinner")
  else if (entry.unread) status.classList.add("unread")
  else status.append(icon(current ? "check" : entry.open ? "chat" : "clock"))
  status.title = entry.status === "approval" ? "Waiting for approval" : entry.status === "working" ? "Working" :
    entry.status === "failed" ? "Error" : entry.unread ? "Unread reply" : ""
  label.className = "chat-name"
  label.textContent = entry.title
  open.title = (entry.archived ? "Restore and open · " : "") + entry.title
  if (status.title) open.setAttribute("aria-label", entry.title + ", " + status.title)
  open.append(status, label, time)
  open.onclick = () => {
    show(false)
    post({ type: "switch", target: entry.key })
    element("prompt").focus()
  }
  container.append(open)
  if (entry.saved) {
    for (const type of ["rename", "archive"] as const) {
      const action = document.createElement("button")
      action.title = type === "rename" ? "Rename chat" : entry.archived ? "Restore chat" : "Archive chat"
      action.setAttribute("aria-label", action.title + " · " + entry.title)
      action.disabled = type === "archive" && (entry.status === "working" || entry.status === "approval")
      action.className = "row-action"
      action.append(icon(type === "rename" ? "pencil" : entry.archived ? "restore" : "archive"))
      action.onclick = () => post({ type, target: entry.key })
      container.append(action)
    }
  }
  if (entry.closable) {
    const button = document.createElement("button")
    button.title = "Close chat"
    button.setAttribute("aria-label", "Close chat · " + entry.title)
    button.className = "row-close"
    button.append(icon("close"))
    button.onclick = () => close(entry.key)
    container.append(button)
  }
  return container
}

export function updateHistory(s: State, close: (key: number) => void) {
  toggle.disabled = !s.connected
  element("chatTitle").textContent = s.title || "New chat"
  toggle.title = s.title || "Chat history"
  const badge = element("activity")
  badge.hidden = !(s.waiting || s.unread || s.running)
  badge.className = s.waiting ? "waiting" : s.unread ? "unread" : "running"
  badge.textContent = String(s.waiting || s.unread || s.running)
  if (s.waiting) badge.prepend(icon("alert"))
  badge.title = s.running + " running · " + s.waiting + " waiting for approval · " + s.unread + " unread"
  const signature = JSON.stringify([s.key, s.sessions, s.offset, s.more])
  if (previous === signature) return
  previous = signature
  if (offset !== s.offset) list.scrollTop = 0
  offset = s.offset
  back.disabled = !offset
  next.disabled = !s.more
  element("pages").hidden = !offset && !s.more
  list.replaceChildren()
  let group = ""
  const today = new Date().setHours(0, 0, 0, 0)
  for (const entry of s.sessions) {
    const heading = entry.status === "working" || entry.status === "approval" ? "Running" :
      entry.open ? "Open" : entry.updated >= today ? "Today" : entry.updated >= today - 86400000 ? "Yesterday" : "Earlier"
    if (heading !== group) {
      const title = document.createElement("strong")
      title.textContent = group = heading
      list.append(title)
    }
    list.append(row(entry, s.key === entry.key, close))
  }
  if (!s.sessions.length) {
    const empty = document.createElement("p")
    empty.textContent = archived && !search.value ? "No archived chats" : "No chats found"
    list.append(empty)
  }
}
