import { checkAttachments, context, cue, expand, type Attachment } from "./context"
import type { Chat } from "./chat"
import { projectLink } from "./link"
import { storage, type CommandContext, type Json } from "quack"
import { supports, type Approval, type CommandLine, type Favorite, type Line, type Permission, type Conversation } from "./shared"
import { contextMarker, selectionMarker, splitReply, titleInstruction, displayPrompt, fields, text, type Fields } from "./wire"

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
const start = "thread/start", resume = "thread/resume", history = "thread/turns/list"
const send = "turn/start", stop = "turn/interrupt"

export class Session {
  state: Conversation = {
    permission: "read", status: "connecting", models: [], model: "", effort: "", cwd: "", error: "", lines: [], attachment: "", attachments: [],
    sent: 0,
  }
  displayedTurn = ""
  private thread = ""
  cursor = ""
  loading = false
  private override = false
  private turn = ""
  private skipTurn?: string

  private parts: Attachment[] = []

  attach(parts: Attachment[]) {
    const next = [...this.parts, ...parts]
    checkAttachments(next)
    this.parts = next
    this.state.attachments = next.map(p => p.label)
    this.state.attachment = this.state.attachments.join(", ")
  }

  private remove(index?: number) {
    if (index === undefined) this.parts = []
    else this.parts.splice(index, 1)
    this.attach([])
  }
  private answers = new Map<string, { line?: Line, pending: string }>()
  private approvals: Approval[] = []
  private group = 0
  private commands = new Map<string, CommandLine>()
  private patches = new Map<string, string>()
  private restoring?: number

  constructor(private chat: Chat, readonly key: number) {}

  get busy() { return this.state.status === "working" || this.state.status === "stopping" }
  get approval() { return this.approvals[0] ?? null }

  private refresh() { this.chat.refresh() }
  private request(method: string, params: Fields) { return this.chat.request(this, method, params) }

  rejoin(p: Fields) {
    const s = this.state
    this.thread = text(p.threadId)
    this.turn = text(p.turnId)
    s.status = p.stopping ? "stopping" : "working"
    s.cwd = text(p.cwd)
    s.model = text(p.model)
    s.effort = text(p.effort)
    if (p.permission === "ask" || p.permission === "auto" || p.permission === "full") s.permission = p.permission
    this.line({ role: "you", text: text(p.prompt) })
  }

  async loadRejoined() {
    this.skipTurn = this.turn
    await this.loadPage().catch(() => {
      this.skipTurn = undefined
      this.state.error = "Could not load chat history."
    })
    await this.request(list, {}).catch(() => {})
  }

  private toggleFavorite(model: string, effort: string) {
    // Read before changing so another project's saved pairs are preserved.
    this.chat.saving = this.chat.saving.then(async () => {
      const pairs = await this.chat.loadFavorites()
      const index = pairs.findIndex(pair => pair.model === model && pair.effort === effort)
      if (index < 0) pairs.push({ model, effort })
      else pairs.splice(index, 1)
      await storage.set("chat.favorites", pairs)
      this.chat.favorites = pairs
    }).catch(() => { this.state.error = "Could not save model favorites." })
    return this.chat.saving
  }

  private remember(pair: Favorite) {
    this.chat.last = pair
    this.chat.saving = this.chat.saving.then(() => storage.set("chat.lastModel", pair))
      .catch(() => { this.state.error = "Could not save model preference." })
    return this.chat.saving
  }

  private finishRestore() {
    clearTimeout(this.restoring)
    this.restoring = undefined
    if (!this.loading && this.thread && this.state.status === "connecting") this.state.status = "ready"
    this.refresh()
  }

  dispose() {
    clearTimeout(this.restoring)
  }

  private line(line: Line) {
    this.state.lines.push(line)
    this.trim()
    this.chat.refresh(this)
  }

  private trim() {
    const lines = this.state.lines
    let size = 0
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]!
      if (line.text.length > 24000) line.text = "… " + line.text.slice(-23990)
      size += line.text.length
      if (size > 32000 || lines.length - i > 100) {
        this.cursor = ""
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
    this.state.permission = this.chat.permission
    this.state.status = this.thread ? "ready" : "offline"
  }

  disconnected(reason: string) {
    this.dispose()
    this.restoring = undefined
    this.thread = ""
    this.loading = false
    this.skipTurn = undefined
    this.resetTurn()
    this.state.error = reason.slice(0, 1000)
    this.refresh()
  }

  async open(thread: string) {
    this.state.permission = this.chat.permission
    this.state.status = "connecting"
    this.state.error = ""
    this.refresh()
    const access = { approvalsReviewer: "user", approvalPolicy: "on-request", sandbox: "read-only" }
    if (thread) await this.request(resume, { ...access, threadId: thread, excludeTurns: true })
    else await this.request(start, { ...access, ephemeral: false, developerInstructions: titleInstruction })
  }

  private async loadPage() {
    this.loading = true
    this.refresh()
    try {
      await this.request(history, { threadId: this.thread, sortDirection: "desc", limit: 6,
        itemsView: "summary", ...(this.cursor ? { cursor: this.cursor } : {}) })
    } catch (e) {
      this.loading = false
      throw e
    }
  }

  private prepend(turns: readonly Json[], cursor: string) {
    const recent = this.state.lines
    this.state.lines = []
    for (const raw of [...turns].reverse()) {
      const turn = fields(raw)
      if (!Array.isArray(turn.items)) continue
      for (const item of turn.items.map(fields)) {
        if (item.type === "userMessage" && Array.isArray(item.content)) {
          const prompt = item.content.map(part => text(fields(part).text)).join("\n")
          this.line({ role: "you", text: displayPrompt(prompt) })
        } else if (item.type === "agentMessage") {
          const { title, body } = splitReply(text(item.text), true)
          if (title) this.chat.applyTitle(this, title)
          if (body) this.line({ role: "codex", text: body })
        } else if (item.type === "commandExecution") {
          this.command(item, true)
        } else if (item.type === "fileChange" && Array.isArray(item.changes)) {
          this.line({ role: "tool", text: "File changes · " + item.changes.map(c => text(fields(c).path)).join(", ") })
        }
      }
      if (turn.status === "interrupted" || turn.status === "inProgress") this.line({ role: "tool", text: "Stopped" })
      if (turn.status === "failed") this.line({ role: "tool", text: text(fields(turn.error).message) || "Turn failed" })
    }
    const size = this.state.lines.length + recent.length
    this.state.lines.push(...recent)
    this.trim()
    this.cursor = this.state.lines.length === size ? cursor : ""
    this.loading = false
  }

  async act(ctx: CommandContext, action: Json) {
    const a = fields(action)
    const s = this.state
    try {
      if (a.type === "open") {
        const target = projectLink(text(a.href), s.cwd)
        if (!target) return
        await ctx.open(target.path, target.position)
      } else if (a.type === "older" && this.cursor && !this.loading && s.status === "ready") {
        await this.loadPage()
      } else if (a.type === "stop" && s.status === "working") {
        s.status = "stopping"
        if (this.turn) await this.interrupt()
      } else if (a.type === "decide" && this.approvals.length && a.id === this.approvals[0]!.id && typeof a.allow === "boolean") {
        const { id } = this.approvals.shift()!
        await this.chat.write({ id, result: { decision: a.allow ? "accept" : "decline" } })
      } else if (a.type === "remove" && typeof a.index === "number" && Number.isInteger(a.index) && a.index >= 0) {
        this.remove(a.index)
      } else if (a.type === "clear") {
        this.remove()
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
              { label: "Allow full access for all chats in this project", value: true },
            ], { title: "Allow commands, file changes anywhere and internet access without approval? This applies to all chats in this project across restarts." })
            if (!confirmed || !this.chat.selected(this) || thread !== this.thread || s.status !== "ready") return
          }
          await this.chat.setPermission(mode)
        } else if (a.type === "context") {
          const parts = await context(ctx)
          if (this.chat.selected(this) && s.status === "ready") this.attach(parts)
        } else if (a.type === "send" && text(a.text).trim()) {
          const prompt = text(a.text).trim()
          if (prompt.length > 12000) throw Error("Send up to 12,000 characters.")
          s.status = "working"
          const parts = this.parts
          const label = s.attachment
          const attachment = parts.length === 1 && parts[0]!.label.startsWith("Selection · ")
            ? selectionMarker + parts[0]!.content
            : parts.length ? contextMarker + (parts.length > 1 ? " " + label : "") + "\n" + parts.map(p => p.label + "\n" + p.content).join("\n\n") : ""
          const input = await expand(prompt) + attachment
          const params: Record<string, Json> = { ...permissions(s.permission), threadId: this.thread, input: [{ type: "text", text: input, text_elements: [] }] }
          if (this.override) {
            params.model = s.model
            if (s.effort) params.effort = s.effort
          }
          // Checkpoint the thread before it can finish with the view closed.
          await this.chat.changed(this, prompt)
          await this.request(send, params)
          if (!this.chat.last && s.models.some(m => m.id === s.model && supports(m, s.effort))) {
            void this.remember({ model: s.model, effort: s.effort })
          }
          this.line({ role: "you", text: prompt + (label ? "\n\n↳ " + label : "") })
          s.sent++
          this.parts = this.parts.filter(p => !parts.includes(p))
          this.attach([])
        }
      }
    } catch (e) {
      s.error = e instanceof Error ? e.message : String(e)
      if (s.status === "connecting") s.status = "offline"
      if (a.type === "send" || a.type === "stop") s.status = this.turn ? "working" : "ready"
      if (a.type === "send" && !this.busy) await this.chat.changed(this)
    }
    this.refresh()
  }

  private interrupt() {
    return this.request(stop, { threadId: this.thread, turnId: this.turn })
  }

  async receive(m: Fields, op?: string) {
    const s = this.state
    const method = text(m.method)
    const p = fields(m.params)
    const id = m.id
    if (op) {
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
        const last = this.chat.last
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
      } else if (op === history) {
        this.loading = false
        if (!Array.isArray(r.data)) {
          s.error = text(fields(m.error).message) || "Could not load chat history."
        } else {
          const turns = this.skipTurn === undefined ? r.data : r.data.filter(raw =>
            this.skipTurn ? fields(raw).id !== this.skipTurn : fields(raw).status !== "inProgress")
          if (!this.cursor && this.skipTurn === undefined) this.displayedTurn = text(fields(turns[0]).id)
          this.prepend(turns, text(r.nextCursor))
        }
        this.skipTurn = undefined
        if (s.status === "connecting" && this.restoring === undefined) this.finishRestore()
      } else if (m.error) {
        const error = (text(fields(m.error).message) || "Codex request failed").slice(0, 1000)
        if (op === start || op === resume) return this.disconnected(error)
        s.error = error
        if (op === stop) {
          if (s.status === "stopping") s.status = "working"
        }
        else {
          this.resetTurn()
          await this.chat.changed(this)
        }
      } else if (op === start || op === resume) {
        const thread = text(fields(r.thread).id)
        if (fields(r.sandbox).type !== "readOnly") return this.disconnected("Codex did not confirm the read-only sandbox")
        try { this.chat.bind(this, thread) }
        catch (e) { return this.disconnected(String(e)) }
        this.thread = thread
        s.cwd = text(r.cwd)
        s.model = text(r.model).slice(0, 100)
        s.effort = text(r.reasoningEffort)
        s.models = []
        this.override = false
        s.lines = []
        this.cursor = ""
        await this.chat.saving
        this.resetTurn()
        if (op === resume) {
          s.status = "connecting"
          await this.loadPage()
        }
        // Check a saved choice before the first prompt, without depending on model/list forever.
        if (this.chat.last) {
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
          await this.chat.write({ id, result: { decision: "decline" } })
        } else {
          void cue("notification")
          this.approvals.push({ id, label: command ? "Allow this command?" : "Allow file changes?", detail })
        }
      } else {
        await this.chat.write({ id, error: { code: -32601, message: "Unsupported request" } })
      }
    } else if (this.thread && p.threadId === this.thread) {
      const item = fields(p.item)
      const turn = fields(p.turn)
      if (method === "turn/started" && !this.turn) {
        await this.started(text(turn.id))
      } else if (method === "quackie/interruptFailed" && this.turn === p.turnId) {
        s.status = "working"
        s.error = text(fields(p.error).message).slice(0, 1000) || "Could not stop the turn."
      } else if (method === "turn/completed") {
        if (this.turn && turn.id !== this.turn) return
        if (turn.status === "completed" || turn.status === "failed") void cue(turn.status === "failed" ? "warning" : "completion")
        if (turn.status === "failed") s.error = (text(fields(turn.error).message) || "Turn failed").slice(0, 1000)
        if (turn.status === "interrupted") this.line({ role: "tool", text: "Stopped" })
        this.resetTurn()
        this.displayedTurn = turn.status === "completed" ? text(turn.id) : ""
        await this.chat.changed(this, undefined, this.displayedTurn)
      } else if (method === "error" && !p.willRetry) {
        s.error = text(fields(p.error).message).slice(0, 1000)
      } else if (method === "item/agentMessage/delta" || (method === "item/completed" && item.type === "agentMessage")) {
        const key = text(p.itemId ?? item.id)
        const done = method === "item/completed"
        const answer = this.answers.get(key) ?? { pending: "" }
        if (done) this.answers.delete(key)
        else this.answers.set(key, answer)
        if (!done && answer.line) {
          answer.line.text += text(p.delta)
        } else {
          const raw = done ? text(item.text) || answer.line?.text || answer.pending : answer.pending + text(p.delta)
          const { title, body } = splitReply(raw, done)
          if (title) this.chat.applyTitle(this, title)
          if (answer.line) answer.line.text = body
          else if (body) {
            answer.pending = ""
            answer.line = { role: "codex", text: body }
            this.line(answer.line)
          } else answer.pending = raw.slice(0, 256)
        }
        this.trim()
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
    if (method.startsWith("item/") && id === undefined) this.chat.refresh(this)
    else this.refresh()
  }

  private async started(turn: string) {
    this.turn = turn
    if (this.state.status === "stopping" && turn) await this.interrupt()
  }
}
