export type CommandLine = {
  role: "command"
  group: number
  text: string
  status: "running" | "completed" | "failed" | "declined" | "stopped"
  exitCode?: number
}
export type Line = CommandLine | { role: "you" | "codex" | "tool", text: string }
export type Approval = { id: string | number, label: string, detail: string }
export type Model = { id: string, name: string, efforts: string[], defaultEffort: string, isDefault?: boolean }
export type Favorite = { model: string, effort: string }
export function supports(model: Model, effort: string) {
  return model.efforts.length ? model.efforts.includes(effort) : effort === ""
}
export type Permission = "read" | "ask" | "auto" | "full"
export type State = {
  permission: Permission
  status: "connecting" | "ready" | "working" | "stopping" | "offline"
  lines: Line[]
  approval: Approval | null
  attachment: string
  error: string
  cwd: string
  models: Model[]
  favorites: Favorite[]
  model: string
  effort: string
  sent: number
}
export type Action =
  | { type: "permission", mode: Permission }
  | ({ type: "choose" | "favorite" } & Favorite)
  | { type: "open", href: string }
  | { type: "send", text: string }
  | { type: "decide", id: string | number, allow: boolean }
  | { type: "attach" | "clear" | "stop" | "new" | "retry" }
