export type Line = { role: "you" | "codex" | "tool", text: string }
export type Approval = { id: string | number, label: string, detail: string }
export type State = {
  status: "connecting" | "ready" | "working" | "stopping" | "offline"
  lines: Line[]
  approval: Approval | null
  attachment: string
  error: string
  cwd: string
  model: string
  sent: number
}
export type Action =
  | { type: "open", href: string }
  | { type: "send", text: string }
  | { type: "decide", id: string | number, allow: boolean }
  | { type: "attach" | "clear" | "stop" | "new" | "retry" }
