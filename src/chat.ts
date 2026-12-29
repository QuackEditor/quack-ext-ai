import { projectLink } from "./link"
import { storage, type CommandContext, type Json, type WebProcess, type WebView } from "quack"
import { supports, type Approval, type CommandLine, type Favorite, type Line, type Permission, type State } from "./shared"

type Fields = { readonly [key: string]: Json }
function fields(value?: Json): Fields {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {}
}
function text(value?: Json): string { return typeof value === "string" ? value : "" }

async function loadFavorites(): Promise<Favorite[]> {
  const values = await storage.get("chat.favorites")
  if (!Array.isArray(values)) return []
  return values.flatMap(value => {
    const { model, effort } = fields(value)
    return typeof model === "string" && typeof effort === "string" ? [{ model, effort }] : []
  })
}

// Codex carries overrides into later turns. Always send all three settings,
// including when the user returns to read-only after granting more access.
function permissions(mode: Permission) {
  return {
    approvalPolicy: mode === "full" ? "never" : "on-request",
    approvalsReviewer: mode === "auto" ? "auto_review" : "user",
    sandboxPolicy: { type: mode === "full" ? "dangerFullAccess" : mode === "read" ? "readOnly" : "workspaceWrite" },
  }
}

const list = "model/list"
const initialize = "initialize", start = "thread/start", send = "turn/start", stop = "turn/interrupt"

// The web page only sees presentation state and can request specific actions.
// App-server IDs, the actual selection and the RPC connection stay in this VM.
export class Chat {
  private state: State = {
    permission: "read", status: "connecting", models: [], favorites: [], model: "", effort: "", cwd: "", error: "", lines: [], attachment: "",
    approval: null, sent: 0,
  }
  private process?: WebProcess
  private next = 0
  private requests = new Map<number, string>()
  private thread = ""
  private override = false
  private turn = ""
  private selection = ""
  private answers = new Map<string, Line>()
  private approvals: Approval[] = []
  private group = 0
  private commands = new Map<string, CommandLine>()
  private patches = new Map<string, string>()
  private timer?: number
  private posting = false
  private dirty = false
  private closed = false

  private last?: Favorite
  private restoring?: number
  private saving: Promise<void>

  constructor(private view: WebView) {
    this.saving = Promise.all([
      loadFavorites().then(pairs => { this.state.favorites = pairs }),
      storage.get("chat.lastModel").then(value => {
        const { model, effort } = fields(value)
        if (typeof model === "string" && typeof effort === "string") this.last = { model, effort }
      }),
    ]).then(() => {}).catch(() => {})
  }

  private toggleFavorite(model: string, effort: string) {
    // Read before changing so another project's saved pairs are preserved.
    this.saving = this.saving.then(async () => {
      const pairs = await loadFavorites()
      const index = pairs.findIndex(pair => pair.model === model && pair.effort === effort)
      if (index < 0) pairs.push({ model, effort })
      else pairs.splice(index, 1)
      await storage.set("chat.favorites", pairs)
      this.state.favorites = pairs
    }).catch(() => { this.state.error = "Could not save model favorites." })
    return this.saving
  }

  private remember(pair: Favorite) {
    this.last = pair
    this.saving = this.saving.then(() => storage.set("chat.lastModel", pair))
      .catch(() => { this.state.error = "Could not save model preference." })
    return this.saving
  }

  private finishRestore() {
    clearTimeout(this.restoring)
    this.restoring = undefined
    if (this.thread && this.state.status === "connecting") this.state.status = "ready"
    this.refresh()
  }

  dispose() {
    clearTimeout(this.restoring)
    this.closed = true
    clearTimeout(this.timer)
  }

  // Coalesce bursts of deltas and keep at most one snapshot in transit.
  refresh() {
    if (this.closed) return
    this.dirty = true
    if (this.timer !== undefined || this.posting) return
    this.timer = setTimeout(async () => {
      this.timer = undefined
      this.dirty = false
      this.posting = true
      try {
        this.state.approval = this.approvals[0] ?? null
        await this.view.postMessage(this.state)
      } catch {
        // A recovering renderer requests a fresh snapshot in onOpen.
      } finally {
        this.posting = false
        if (this.dirty) this.refresh()
      }
    }, 40)
  }

  private line(line: Line) {
    this.state.lines.push(line)
    this.trim()
    this.refresh()
  }

  private trim() {
    const lines = this.state.lines
    let size = 0
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]!
      if (line.text.length > 24000) line.text = "… " + line.text.slice(-23990)
      size += line.text.length
      if (size > 32000 || lines.length - i > 100) {
        lines.splice(0, i + 1)
        break
      }
    }
  }

  private command(item: Fields, completed: boolean) {
    const id = text(item.id)
    if (!id) return
    let line = this.commands.get(id)
    if (!line) {
      const previous = this.state.lines.at(-1)
      const group = previous?.role === "command" ? previous.group : ++this.group
      const command = text(item.command)
      line = { role: "command", group, status: "running",
        text: command.length > 2000 ? command.slice(0, 1999) + "…" : command }
      this.line(line)
      this.commands.set(id, line)
    }
    if (!completed) return
    this.commands.delete(id)
    if (typeof item.exitCode === "number") line.exitCode = item.exitCode
    line.status = item.status === "declined" ? "declined" :
      item.status === "failed" || line.exitCode ? "failed" : "completed"
  }

  private resetTurn() {
    for (const command of this.commands.values()) command.status = "stopped"
    this.commands.clear()
    this.turn = ""
    this.answers.clear()
    this.patches.clear()
    this.approvals = []
    this.state.status = this.thread ? "ready" : "offline"
  }

  private disconnected(reason: string) {
    clearTimeout(this.restoring)
    this.restoring = undefined
    this.process = undefined
    this.requests.clear()
    this.thread = ""
    this.resetTurn()
    this.state.error = reason.slice(0, 1000)
    this.refresh()
  }

  async connect() {
    this.state.permission = "read"
    this.state.status = "connecting"
    this.state.error = ""
    this.refresh()
    try {
      this.process = await this.view.startProcess("codex", {
        onMessage: message => this.receive(fields(message)),
        onExit: reason => this.disconnected(reason),
      })
      await this.request(initialize, {
        clientInfo: { name: "quackie", title: "Quackie", version: "0.3.0" },
        capabilities: { experimentalApi: false },
      })
    } catch (e) {
      this.disconnected(String(e))
    }
  }

  private async request(method: string, params: Fields) {
    const id = ++this.next
    if (!this.process) throw Error("Codex is disconnected")
    this.requests.set(id, method)
    try {
      await this.process.send({ method, params, id })
    } catch (e) {
      this.requests.delete(id)
      throw e
    }
  }

  private async newThread() {
    for (const [id, op] of this.requests) if (op === list) this.requests.delete(id)
    const previous = this.thread
    this.thread = ""
    this.resetTurn()
    this.state.permission = "read"
    this.state.status = "connecting"
    this.state.error = ""
    this.refresh()
    if (previous) {
      await this.process?.send({ method: "thread/unsubscribe", id: ++this.next, params: { threadId: previous } })
    }
    await this.request(start, { approvalsReviewer: "user", approvalPolicy: "on-request", sandbox: "read-only", ephemeral: true })
  }

  async act(ctx: CommandContext, action: Json) {
    const a = fields(action)
    const s = this.state
    try {
      if (a.type === "open") {
        const target = projectLink(text(a.href), s.cwd)
        if (!target) return
        await ctx.open(target.path, target.position)
      } else if (a.type === "retry" && s.status === "offline") {
        if (this.process) await this.newThread()
        else await this.connect()
      } else if (a.type === "stop" && s.status === "working") {
        s.status = "stopping"
        if (this.turn) await this.interrupt()
      } else if (a.type === "decide" && this.approvals.length && a.id === this.approvals[0]!.id && typeof a.allow === "boolean") {
        const { id } = this.approvals.shift()!
        await this.process?.send({ id, result: { decision: a.allow ? "accept" : "decline" } })
      } else if (a.type === "clear") {
        this.selection = s.attachment = ""
      } else if ((a.type === "choose" || a.type === "favorite") && this.thread) {
        const model = s.models.find(m => m.id === a.model)
        if (!model || typeof a.effort !== "string") return
        if (!supports(model, a.effort)) return
        if (a.type === "favorite") await this.toggleFavorite(model.id, a.effort)
        else {
          s.model = model.id
          s.effort = a.effort
          this.override = true
          await this.remember({ model: model.id, effort: a.effort })
        }
      } else if (s.status === "ready") {
        s.error = ""
        if (a.type === "permission") {
          const mode = a.mode
          if (mode !== "read" && mode !== "ask" && mode !== "auto" && mode !== "full") return
          if (mode === "full" && s.permission !== "full") {
            const thread = this.thread
            const confirmed = await ctx.pick([
              { label: "Cancel", value: false },
              { label: "Allow full access for this chat", value: true },
            ], { title: "Allow commands, file changes anywhere and internet access without approval?" })
            if (!confirmed || this.closed || thread !== this.thread || s.status !== "ready") return
          }
          s.permission = mode
        } else if (a.type === "new") {
          await this.newThread()
        } else if (a.type === "attach") {
          const content = (await ctx.readSelections().catch(() => [])).filter(Boolean).join("\n")
          if (!content) throw Error("Select text in the editor with Quackie docked on the right.")
          if (content.length > 24000) throw Error("Select up to 24,000 characters.")
          this.selection = content
          s.attachment = "Selection · " + content.length + " chars"
        } else if (a.type === "send" && text(a.text).trim()) {
          const prompt = text(a.text).trim()
          if (prompt.length > 12000) throw Error("Send up to 12,000 characters.")
          const input = this.selection ? prompt + "\n\nSelected text:\n" + this.selection : prompt
          s.status = "working"
          const params: Record<string, Json> = { ...permissions(s.permission), threadId: this.thread, input: [{ type: "text", text: input, text_elements: [] }] }
          if (this.override) {
            params.model = s.model
            if (s.effort) params.effort = s.effort
          }
          await this.request(send, params)
          if (!this.last && s.models.some(m => m.id === s.model && supports(m, s.effort))) {
            void this.remember({ model: s.model, effort: s.effort })
          }
          this.line({ role: "you", text: prompt + (s.attachment ? "\n\n↳ " + s.attachment : "") })
          s.sent++
          this.selection = s.attachment = ""
        }
      }
    } catch (e) {
      s.error = e instanceof Error ? e.message : String(e)
      if (s.status === "connecting") s.status = "offline"
      if (a.type === "send" || a.type === "stop") s.status = this.turn ? "working" : "ready"
    }
    this.refresh()
  }

  private interrupt() {
    return this.request(stop, { threadId: this.thread, turnId: this.turn })
  }

  private async receive(m: Fields) {
    const s = this.state
    const method = text(m.method)
    const p = fields(m.params)
    const id = m.id
    if (!method && typeof id === "number") {
      const op = this.requests.get(id)
      if (!op) return
      this.requests.delete(id)
      const r = fields(m.result)
      if (op === list) {
        // Model discovery is optional. A failed or late reply must never reset a turn.
        if (Array.isArray(r.data)) {
          for (const entry of r.data) {
            const item = fields(entry)
            const id = text(item.model)
            if (!id || item.hidden || s.models.some(m => m.id === id)) continue
            const efforts = Array.isArray(item.supportedReasoningEfforts)
              ? item.supportedReasoningEfforts.map(e => text(fields(e).reasoningEffort)).filter(Boolean) : []
            const preferred = text(item.defaultReasoningEffort)
            const defaultEffort = efforts.includes(preferred) ? preferred : efforts[0] || ""
            s.models.push({ id, name: text(item.displayName) || id, efforts, defaultEffort, isDefault: item.isDefault === true })
            if (id === s.model && !efforts.includes(s.effort)) s.effort = defaultEffort
          }
        }
        const last = this.last
        if (this.restoring !== undefined && last && !this.override &&
            s.models.some(model => model.id === last.model && supports(model, last.effort))) {
          s.model = last.model
          s.effort = last.effort
          this.override = true
          this.finishRestore()
        }
        if (text(r.nextCursor) && s.models.length < 100) {
          await this.request(list, { cursor: text(r.nextCursor) }).catch(() => this.finishRestore())
        } else if (this.restoring !== undefined) this.finishRestore()
      } else if (m.error) {
        s.error = (text(fields(m.error).message) || "Codex request failed").slice(0, 1000)
        if (op === stop) s.status = "working"
        else this.resetTurn()
      } else if (op === initialize) {
        await this.process?.send({ method: "initialized" })
        await this.newThread()
      } else if (op === start) {
        this.thread = text(fields(r.thread).id)
        if (!this.thread) throw Error("Codex returned no thread")
        if (fields(r.sandbox).type !== "readOnly") throw Error("Codex did not confirm the read-only sandbox")
        s.cwd = text(r.cwd)
        s.model = text(r.model).slice(0, 100)
        s.effort = text(r.reasoningEffort)
        s.models = []
        this.override = false
        s.lines = []
        this.selection = s.attachment = ""
        await this.saving
        this.resetTurn()
        // Check a saved choice before the first prompt, without depending on model/list forever.
        if (this.last) {
          s.status = "connecting"
          this.restoring = setTimeout(() => this.finishRestore(), 2000)
        }
        await this.request(list, {}).catch(() => this.finishRestore())
      } else if (op === send && !this.turn && s.status !== "ready") {
        await this.started(text(fields(r.turn).id))
      }
    } else if (typeof id === "number" || typeof id === "string") {
      if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
        const command = method.startsWith("item/command")
        const action = command ? text(p.command) : this.patches.get(text(p.itemId))
        const detail = [action, text(p.cwd), text(p.reason)].filter(Boolean).join("\n")
        if (p.threadId !== this.thread || s.status !== "working" || this.approvals.length >= 8 ||
            (this.turn && p.turnId !== this.turn) || !action || detail.length > 6000 || p.grantRoot) {
          if (p.threadId === this.thread) this.line({ role: "tool", text: "Declined a request that could not be reviewed in full." })
          await this.process?.send({ id, result: { decision: "decline" } })
        } else {
          this.approvals.push({ id, label: command ? "Allow this command?" : "Allow file changes?", detail })
        }
      } else {
        await this.process?.send({ id, error: { code: -32601, message: "Unsupported request" } })
      }
    } else if (this.thread && p.threadId === this.thread) {
      const item = fields(p.item)
      const turn = fields(p.turn)
      if (method === "turn/started" && !this.turn) {
        await this.started(text(turn.id))
      } else if (method === "turn/completed") {
        if (this.turn && turn.id !== this.turn) return
        if (turn.status === "failed") s.error = (text(fields(turn.error).message) || "Turn failed").slice(0, 1000)
        if (turn.status === "interrupted") this.line({ role: "tool", text: "Stopped" })
        this.resetTurn()
      } else if (method === "error" && !p.willRetry) {
        s.error = text(fields(p.error).message).slice(0, 1000)
      } else if (method === "item/agentMessage/delta" || (method === "item/completed" && item.type === "agentMessage")) {
        const key = text(p.itemId ?? item.id)
        let line = this.answers.get(key)
        if (!line) {
          line = { role: "codex", text: "" }
          this.answers.set(key, line)
          this.line(line)
        }
        line.text = method === "item/completed" ? text(item.text) || line.text : line.text + text(p.delta)
        this.trim()
        if (method === "item/completed") this.answers.delete(key)
      } else if (method === "item/started" && item.type === "fileChange" && Array.isArray(item.changes)) {
        const changes = item.changes.map(fields)
        const patch = changes.map(change => text(change.path) + "\n" + text(change.diff)).join("\n")
        if (patch.length <= 6000 && this.patches.size < 16) this.patches.set(text(item.id), patch)
        this.line({ role: "tool", text: "Proposed edits · " + changes.map(change => text(change.path)).join(", ").slice(0, 500) })
      } else if ((method === "item/started" || method === "item/completed") && item.type === "commandExecution") {
        if (s.status !== "working" && s.status !== "stopping") return
        if (this.turn && p.turnId && p.turnId !== this.turn) return
        this.command(item, method === "item/completed")
      } else if (method === "serverRequest/resolved") {
        this.approvals = this.approvals.filter(a => a.id !== p.requestId)
      } else return
    } else return
    this.refresh()
  }

  private async started(turn: string) {
    this.turn = turn
    if (this.state.status === "stopping" && turn) await this.interrupt()
  }
}
