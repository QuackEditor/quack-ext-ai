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
export const pageSize = 40
export type SessionRow = {
  open: boolean
  closable: boolean
  saved: boolean
  key: number
  title: string
  updated: number
  unread: boolean
  archived: boolean
  status: "working" | "approval" | "idle" | "failed"
}
export type State = {
  key: number
  title: string
  approval: Approval | null
  favorites: Favorite[]
  sessions: SessionRow[]
  openKeys: number[]
  closable: boolean
  more: boolean
  offset: number
  waiting: number
  running: number
  unread: number
  connected: boolean
  older: boolean
  loading: boolean
} & Conversation
export type Conversation = {
  permission: Permission
  status: "connecting" | "ready" | "working" | "stopping" | "offline"
  lines: Line[]
  attachment: string
  attachments: string[]
  error: string
  cwd: string
  models: Model[]
  model: string
  effort: string
  sent: number
}
export type Action =
  | { type: "close", target: number, draft: boolean }
  | { type: "switch" | "rename" | "archive", target: number }
  | { type: "search", query: string, archived: boolean, offset: number }
  | { type: "older" }
  | { type: "permission", mode: Permission }
  | ({ type: "choose" | "favorite" } & Favorite)
  | { type: "open", href: string }
  | { type: "send", text: string }
  | { type: "decide", id: string | number, allow: boolean }
  | { type: "remove", index: number }
  | { type: "context" | "attach" | "clear" | "stop" | "new" | "retry" }
