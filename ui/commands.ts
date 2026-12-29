import { icon } from "./icons"
import type { CommandLine, Line } from "../src/shared"

export function conversation(lines: Line[]) {
  const rows: (Exclude<Line, CommandLine> | CommandLine[])[] = []
  for (const line of lines) {
    const previous = rows.at(-1)
    if (line.role !== "command") rows.push(line)
    else if (Array.isArray(previous) && previous[0]!.group === line.group) previous.push(line)
    else rows.push([line])
  }
  return rows
}

function preview(commands: CommandLine[], running: boolean) {
  const stopped = commands.some(c => c.status === "stopped")
  const failed = commands.filter(c => c.status === "failed").length
  const declined = commands.filter(c => c.status === "declined").length
  const verb = running ? "Running" : stopped ? "Stopped" : "Ran"
  if (commands.length === 1) {
    const command = commands[0]!
    const label = failed ? "Failed" : declined ? "Declined" : verb
    return label + " " + command.text.replace(/\s+/g, " ").trim()
  }
  let label = verb + " " + commands.length + " commands"
  if (failed) label += " · " + failed + " failed"
  if (declined) label += " · " + declined + " declined"
  return label
}

// Keep the disclosure and existing command nodes alive across streamed updates.
export function renderCommands(row: HTMLElement, commands: CommandLine[], expanded: Set<string>) {
  const key = String(commands[0]!.group)
  let details = row.querySelector("details")
  if (!details || details.dataset.group !== key) {
    details = document.createElement("details")
    details.dataset.group = key
    details.open = expanded.has(key)
    const summary = document.createElement("summary")
    summary.append(icon("terminal"), document.createElement("span"), icon("right"))
    details.append(summary)
    row.replaceChildren(details)
  }
  const label = details.querySelector("span")!
  const running = commands.some(c => c.status === "running")
  label.classList.toggle("shining", running)
  const title = preview(commands, running)
  if (label.textContent !== title) label.textContent = title
  commands.forEach((command, i) => {
    const entry = details.children[i + 1] || details.appendChild(document.createElement("div"))
    const result = command.status === "failed" && command.exitCode ? "Exit " + command.exitCode : command.status
    if (entry.firstElementChild?.textContent === result && entry.lastElementChild?.textContent === command.text) return
    entry.className = command.status
    const status = document.createElement("span")
    status.textContent = result
    const code = document.createElement("code")
    code.textContent = command.text
    entry.replaceChildren(status, code)
  })
  while (details.children.length > commands.length + 1) details.lastElementChild!.remove()
}
