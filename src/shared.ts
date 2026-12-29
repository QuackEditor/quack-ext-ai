export type Line = { role: "you" | "codex" | "tool", text: string }
export type Approval = { id: string | number, label: string, detail: string }
export type Model = { id: string, name: string, efforts: string[], defaultEffort: string, isDefault?: boolean }
export type State = {
  status: "connecting" | "ready" | "working" | "stopping" | "offline"
  lines: Line[]
  approval: Approval | null
  attachment: string
  error: string
  cwd: string
  models: Model[]
  model: string
  effort: string
  sent: number
}
export type Action =
  | { type: "choose", model: string, effort: string }
  | { type: "open", href: string }
  | { type: "send", text: string }
  | { type: "decide", id: string | number, allow: boolean }
  | { type: "attach" | "clear" | "stop" | "new" | "retry" }
