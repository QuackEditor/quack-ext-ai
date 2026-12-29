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
  const open = document.createElement("button")
  open.className = entry.status
  open.setAttribute("aria-current", String(current))
  const status = document.createElement("span")
  const label = document.createElement("span")
  const time = document.createElement("time")
  time.textContent = age(entry.updated)
  time.title = new Date(entry.updated).toLocaleString()
  status.textContent = entry.status === "approval" ? "!" : entry.status === "failed" ? "×" :
    entry.status === "working" ? "" : entry.unread ? "●" : current ? "✓" : ""
  status.title = entry.status === "approval" ? "Waiting for approval" : entry.status === "working" ? "Working" :
    entry.status === "failed" ? "Error" : entry.unread ? "Unread reply" : ""
  label.textContent = entry.title
  open.title = (entry.archived ? "Restore and open · " : "") + entry.title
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
      const path = type === "rename" ? "M4 20l5-1L21 7l-4-4L5 15zM14 6l4 4" :
        entry.archived ? "M4 11h11a5 5 0 0 1 0 10h-4M9 6l-5 5 5 5" : "M3 4h18v5H3zM5 9v11h14V9M10 13h4"
      action.innerHTML = '<svg viewBox="0 0 24 24"><path d="' + path + '"/></svg>'
      action.onclick = () => post({ type, target: entry.key })
      container.append(action)
    }
  }
  if (entry.closable) {
    const button = document.createElement("button")
    button.title = "Close chat"
    button.setAttribute("aria-label", "Close chat · " + entry.title)
    button.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 5l14 14M19 5 5 19"/></svg>'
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
  badge.textContent = s.waiting ? "! " + s.waiting : s.unread ? "● " + s.unread : String(s.running)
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
  if (!s.sessions.length) list.textContent = "No chats found"
}
