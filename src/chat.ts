import { storage, type CommandContext, type Json, type WebProcess, type WebView } from "quack"
import type { Attachment } from "./context"
import { Session } from "./session"
import { fields, text, type Fields } from "./wire"
import { pageSize, type Favorite, type Permission, type SessionRow, type State } from "./shared"

export type Category = "running" | "approvals" | "unread"

type Entry = {
  key: number
  thread: string
  title: string
  updated: number
  archived: boolean
  unread: boolean
  titlePending?: boolean
  titleInput?: string
  revision?: string
  live?: Session
}
const indexKey = "chat.sessions"

// Only opaque local keys cross the WebView boundary. Thread IDs come from
// Codex or this project's index, never from a page action.
export class Chat {
  private entries = new Map<number, Entry>()
  private threads = new Map<string, Session>()
  private restored = false
  private picker?: ReturnType<Chat["summaries"]>
  private active: Entry
  private serial = 0
  private process?: WebProcess
  private connected = false
  private next = 0
  private requests = new Map<number, { method: string, session: Session }>()
  private timer?: number
  private posting = false
  private dirty = false
  private closed = false
  permission: Permission = "read"
  favorites: Favorite[] = []
  last?: Favorite
  saving: Promise<void>
  private writes = Promise.resolve()
  private storageError = ""
  private query = ""
  private archived = false
  private offset = 0

  private lastMatch = new Map<Category, number>()
  private markers = false

  constructor(private view: WebView, private pending?: Category) {
    view.onVisibilityChange(visible => { if (visible) this.refresh() })
    this.active = this.create()
    this.saving = Promise.all([
      this.loadFavorites().then(pairs => { this.favorites = pairs }),
      storage.get("chat.lastModel").then(value => {
        const { model, effort } = fields(value)
        if (typeof model === "string" && typeof effort === "string") this.last = { model, effort }
      }),
    ]).then(() => {}).catch(() => {})
  }

  private create(thread = "", title = "", updated = Date.now(), archived = false, unread = false) {
    const entry: Entry = { key: ++this.serial, thread, title, updated, archived, unread }
    this.entries.set(entry.key, entry)
    return entry
  }

  private async restore() {
    const index = fields(await storage.project.get(indexKey))
    const mode = index.permission
    if (mode === "ask" || mode === "auto" || mode === "full") this.permission = mode
    if (!Array.isArray(index.entries)) return
    const seen = new Set<string>()
    for (const raw of index.entries) {
      const { thread, title, updated, archived, unread, running } = fields(raw)
      if (typeof thread !== "string" || !thread || seen.has(thread) || !text(title) || typeof updated !== "number") continue
      seen.add(thread)
      const entry = this.create(thread, text(title).slice(0, 100), updated, archived === true, unread === true || running === true)
      if (thread === index.selected && !entry.archived) {
        this.entries.delete(this.active.key)
        this.active = entry
      }
    }
  }

  // Serialize writes so a slow checkpoint cannot revert a later switch.
  private save() {
    this.writes = this.writes.then(async () => {
      const entries = Array.from(this.entries.values()).filter(e => e.title && e.thread)
        .map(({ thread, title, updated, archived, unread, live }) => ({ thread, title, updated, archived, unread, running: !!live?.busy }))
      await storage.project.set(indexKey, { permission: this.permission, selected: this.active.title ? this.active.thread : "", entries })
      if (this.storageError) {
        this.storageError = ""
        this.refresh()
      }
    }).catch(() => {
      this.storageError = "Could not save chat history for this project."
      this.refresh()
    })
    return this.writes
  }

  async setPermission(mode: Permission) {
    this.permission = mode
    for (const { live } of this.entries.values()) {
      if (live && !live.busy) live.state.permission = mode
    }
    await this.save()
  }

  async changed(session: Session, prompt?: string, completed?: string) {
    const entry = this.entries.get(session.key)
    if (!entry || entry.live !== session) return
    if (prompt && !entry.title) {
      entry.title = prompt.replace(/\s+/g, " ").slice(0, 100)
      entry.titleInput = JSON.stringify({ prompt: prompt.slice(0, 1200), attachments: session.state.attachment.slice(0, 400) })
    } else if (entry.titleInput && !session.busy) {
      const input = entry.titleInput
      entry.titleInput = undefined
      // model/list has no prices. Never silently upgrade to a full-size model.
      const model = ["gpt-6-luna", "gpt-5.6-luna", "gpt-5.4-mini", "gpt-5.1-codex-mini"].find(id =>
        session.state.models.some(m => m.id === id && m.efforts.includes("low")))
      if (completed && model) {
        entry.titlePending = true
        void this.write({ method: "quackie/title", params: { key: entry.key, model, input } }).catch(() => {})
      }
    }
    entry.updated = Date.now()
    entry.revision = completed
    entry.unread = !!completed
    this.refresh()
    await this.save()
  }

  // The worker outlives the page. Its saved revisions distinguish a finished
  // reply from an interrupted turn or an old "running" history checkpoint.
  private restoreUnread(saved: Fields) {
    const indexed = new Map(Array.from(this.entries.values(), e => [e.thread, e]))
    for (const e of this.entries.values()) {
      e.revision = undefined
      e.unread = false
    }
    for (const [thread, revision] of Object.entries(saved)) {
      if (!thread || typeof revision !== "string" || !revision) continue
      const entry = indexed.get(thread) ?? this.create(thread, "Unread reply")
      entry.revision = revision
      entry.unread = true
    }
  }

  private async seen(entry: Entry, revision: string) {
    if (this.markers) {
      try {
        await this.write({ method: "quackie/seen", params: { threadId: entry.thread, turnId: revision } })
      } catch {
        this.storageError = "Could not mark the reply as read."
        return
      }
    }
    if (entry.revision !== revision) return
    entry.revision = undefined
    if (entry.unread) {
      entry.unread = false
      this.refresh()
      await this.save()
    }
  }

  private nextMatch(category: Category) {
    const matches = Array.from(this.entries.values()).filter(e =>
      category === "approvals" ? e.live?.approval :
      category === "running" ? e.live?.busy && !e.live.approval : e.unread)
    // Keep a stable order even if streaming events update chat summaries.
    matches.sort((a, b) => b.updated - a.updated || b.key - a.key)
    const previous = matches.findIndex(e => e.key === this.lastMatch.get(category))
    const entry = matches[previous + 1] ?? matches[0]
    if (entry) this.lastMatch.set(category, entry.key)
    return entry
  }

  async cycle(category: Category) {
    if (!this.connected) {
      this.pending = category
      return
    }
    const match = this.nextMatch(category)
    if (match) await this.select(match)
  }

  async loadFavorites(): Promise<Favorite[]> {
    const values = await storage.get("chat.favorites")
    if (!Array.isArray(values)) return []
    return values.flatMap(value => {
      const { model, effort } = fields(value)
      return typeof model === "string" && typeof effort === "string" ? [{ model, effort }] : []
    })
  }

  dispose() {
    this.closed = true
    clearTimeout(this.timer)
    for (const entry of this.entries.values()) entry.live?.dispose()
  }

  private blank() {
    return Array.from(this.entries.values()).find(e => !e.title) ?? this.create()
  }

  private otherOpen(entry: Entry) {
    return Array.from(this.entries.values()).filter(e => e !== entry && e.live && !e.archived)
      .sort((a, b) => b.updated - a.updated)[0]
  }

  private closable(entry: Entry) {
    const session = entry.live
    return !!session && !entry.archived && !session.busy && session.state.status !== "connecting" &&
      (!!entry.title || !!this.otherOpen(entry))
  }

  private async close(ctx: CommandContext, entry: Entry, draft: boolean) {
    const session = entry.live
    if (!session || !this.closable(entry)) return
    if (draft || session.state.attachment) {
      const confirmed = await ctx.pick([
        { label: "Cancel", value: false },
        { label: "Discard draft and close", value: true },
      ], { title: "Discard the unsent draft and attachments?" })
      if (!confirmed || this.closed || session !== entry.live || !this.closable(entry)) return
    }

    session.dispose()
    entry.live = undefined
    for (const [id, request] of this.requests) {
      if (request.session === session) this.requests.delete(id)
    }
    const subscribed = this.threads.get(entry.thread) === session && this.threads.delete(entry.thread)
    if (!entry.title) this.entries.delete(entry.key)
    // Queue unsubscribe before a possible resume of the same thread.
    if (subscribed) {
      void this.write({ method: "thread/unsubscribe", id: ++this.next, params: { threadId: entry.thread } })
        .catch(() => {
          if (this.active.live) this.active.live.state.error = "Could not unsubscribe from the closed chat."
          this.refresh()
        })
    }
    if (this.active === entry) await this.select(this.otherOpen(entry) ?? this.blank())
  }

  private summaries() {
    const rows: SessionRow[] = []
    const openKeys: number[] = []
    let running = 0, waiting = 0, unread = 0
    for (const e of this.entries.values()) {
      if (e.live) openKeys.push(e.key)
      if (e.live?.approval) waiting++
      else if (e.live?.busy) running++
      if (e.unread) unread++
      const title = e.title || "New chat"
      if (e.archived !== this.archived || !title.toLowerCase().includes(this.query)) continue
      rows.push({ open: !!e.live && !e.archived, closable: this.closable(e), saved: !!e.title, key: e.key, title, updated: e.updated, unread: e.unread, archived: e.archived,
        status: e.live?.approval ? "approval" : e.live?.busy ? "working" : e.live?.state.error ? "failed" : "idle" })
    }
    const priority = { approval: 2, working: 1, failed: 0, idle: 0 }
    rows.sort((a, b) => priority[b.status] - priority[a.status] || Number(b.open) - Number(a.open) || b.updated - a.updated || b.key - a.key)
    if (this.offset >= rows.length) this.offset = 0
    return { running, waiting, unread, openKeys, closable: this.closable(this.active), sessions: rows.slice(this.offset, this.offset + pageSize),
      offset: this.offset, more: rows.length > this.offset + pageSize }
  }

  private snapshot(): State {
    const current = this.active.live!
    this.picker ??= this.summaries()
    return { ...current.state, ...this.picker, favorites: this.favorites, approval: current.approval,
      error: current.state.error || this.storageError, connected: this.connected,
      key: this.active.key, title: this.active.title, older: !!current.cursor, loading: current.loading }
  }

  selected(session: Session) {
    return !this.closed && this.active.live === session
  }

  // Coalesce bursts of deltas and keep at most one snapshot in transit.
  refresh(contentOnly?: Session) {
    // Background deltas only mutate their session. Approval, completion and
    // other picker changes invalidate the cached list even for a hidden chat.
    if (contentOnly && !this.selected(contentOnly)) return
    if (!contentOnly) this.picker = undefined
    if (this.closed || !this.active.live) return
    this.dirty = true
    if (this.timer !== undefined || this.posting) return
    this.timer = setTimeout(async () => {
      this.timer = undefined
      this.dirty = false
      this.posting = true
      try {
        const entry = this.active, revision = entry.revision
        await this.view.postMessage(this.snapshot())
        if (revision && entry === this.active && this.view.visible && !this.closed &&
            entry.revision === revision && entry.live?.displayedTurn === revision) {
          await this.seen(entry, revision)
        }
      } catch {
        // A recovering renderer requests a fresh snapshot in onOpen.
      } finally {
        this.posting = false
        if (this.dirty) this.refresh(this.active.live)
      }
    }, 40)
  }

  private queued: Attachment[] = []

  attach(part: Attachment) {
    const session = this.active.live
    if (!this.connected || !session) {
      this.queued.push(part)
      return
    }
    try { session.attach([part]) }
    catch (e) { session.state.error = String(e) }
    this.refresh()
  }

  async connect() {
    try {
      if (!this.restored) {
        await this.restore()
        this.restored = true
      }
      const session = this.active.live ??= new Session(this, this.active.key)
      session.state.status = "connecting"
      session.state.error = ""
      this.refresh()
      this.process = await this.view.startProcess("codex", {
        onMessage: message => this.receive(fields(message)),
        onExit: reason => this.disconnected(reason),
      })
      await this.initialize(session)
    } catch (e) {
      this.disconnected(String(e))
    }
  }

  private initialize(session: Session) {
    return this.request(session, "initialize", {
      clientInfo: { name: "quackie", title: "Quackie", version: "0.3.0" },
      capabilities: { experimentalApi: false },
    })
  }

  private disconnected(reason: string) {
    this.connected = false
    this.process = undefined
    this.requests.clear()
    this.threads.clear()
    this.active.live ??= new Session(this, this.active.key)
    for (const entry of this.entries.values()) entry.live?.disconnected(reason)
    this.refresh()
  }

  async write(value: Json) {
    if (!this.process) throw Error("Codex is disconnected")
    await this.process.send(value)
  }

  async request(session: Session, method: string, params: Fields) {
    const id = ++this.next
    this.requests.set(id, { session, method })
    try {
      await this.write({ method, params, id })
    } catch (e) {
      this.requests.delete(id)
      throw e
    }
  }

  private async receive(m: Fields) {
    const id = m.id
    if (m.method === "quackie/title") {
      const { key, title } = fields(m.params)
      const entry = typeof key === "number" && this.entries.get(key)
      if (entry && entry.titlePending && typeof title === "string" && title) {
        entry.titlePending = false
        entry.title = title
        this.refresh()
        await this.save()
      }
      return
    }
    if (m.method === "quackie/statusError") {
      this.storageError = "Could not save unread replies for this project."
      this.refresh()
      return
    }
    if (!this.connected && m.method === "quackie/rejoin") {
      const p = fields(m.params), thread = text(p.threadId)
      if (!thread) return
      let entry = Array.from(this.entries.values()).find(e => e.thread === thread)
      if (!entry) {
        entry = this.create(thread, text(p.prompt).slice(0, 100))
        if (!this.active.thread && !this.active.title) {
          this.entries.delete(this.active.key)
          this.active = entry
        }
      }
      entry.archived = entry.unread = false
      entry.live = new Session(this, entry.key)
      this.bind(entry.live, thread)
      entry.live.rejoin(p)
      return
    }
    if (!m.method && typeof id === "number") {
      const request = this.requests.get(id)
      if (!request) return
      this.requests.delete(id)
      const { session, method } = request
      if (method === "initialize") {
        if (m.error) {
          session.disconnected(text(fields(m.error).message) || "Codex initialization failed")
          return
        }
        await this.write({ method: "initialized" })
        const unread = fields(m.result).unread
        this.markers = !!unread
        if (unread) this.restoreUnread(fields(unread))
        // Apply the original status click before opening or marking any other chat read.
        const match = this.pending && this.nextMatch(this.pending)
        this.pending = undefined
        if (match && match !== this.active) {
          if (this.active.live === session) this.active.live = undefined
          if (!this.active.thread) this.entries.delete(this.active.key)
          this.active = match
          match.archived = false
        }
        this.connected = true
        if (this.threads.size || match || unread) void this.save()
        if (!this.active.live?.busy) await this.open(this.active)
        for (const part of this.queued.splice(0)) this.attach(part)
        for (const live of this.threads.values()) {
          if (live.busy) await live.loadRejoined()
        }
        this.refresh()
        return
      }
      await session.receive(m, method)
      return
    }
    const thread = text(fields(m.params).threadId)
    const session = this.threads.get(thread)
    if (session) await session.receive(m)
    else if (typeof id === "number" || typeof id === "string") {
      await this.write(text(m.method).endsWith("/requestApproval") ? { id, result: { decision: "decline" } }
        : { id, error: { code: -32601, message: "Unsupported request" } })
    }
  }

  bind(session: Session, thread: string) {
    const entry = this.entries.get(session.key)!
    const owner = this.threads.get(thread)
    if (!thread || (entry.title && entry.thread !== thread) || (owner && owner !== session)) {
      throw Error("Unexpected Codex thread")
    }
    this.threads.set(thread, session)
    entry.thread = thread
  }

  private async open(entry: Entry) {
    const session = entry.live ??= new Session(this, entry.key)
    try {
      await session.open(entry.title ? entry.thread : "")
    } catch (e) {
      session.disconnected(String(e))
    }
  }

  private async select(entry: Entry) {
    this.active = entry
    entry.archived = false
    if (!entry.revision) entry.unread = false
    if (!entry.live || entry.live.state.status === "offline") await this.open(entry)
    this.refresh()
    await this.save()
  }

  async act(ctx: CommandContext, action: Json) {
    const a = fields(action)
    const current = this.active.live
    if (!current || (a.key !== undefined && a.key !== this.active.key)) return
    if (a.type === "retry" && current.state.status === "offline") {
      if (this.connected) await this.open(this.active)
      else if (this.process) {
        current.state.status = "connecting"
        await this.initialize(current)
      } else await this.connect()
    } else if (a.type === "search") {
      this.query = text(a.query).trim().toLowerCase().slice(0, 100)
      this.archived = a.archived === true
      this.offset = typeof a.offset === "number" && Number.isSafeInteger(a.offset) && a.offset >= 0 ? a.offset : 0
    } else if (!this.connected) return
    else if (a.type === "new") {
      const blank = this.blank()
      if (blank !== this.active || current.state.status === "offline") await this.select(blank)
    } else if (typeof a.target === "number") {
      const entry = this.entries.get(a.target)
      if (!entry) return
      if (a.type === "switch") await this.select(entry)
      else if (a.type === "close") await this.close(ctx, entry, a.draft === true)
      else if (a.type === "rename" && entry.title) {
        const title = (await ctx.prompt({ title: "Rename chat", value: entry.title }))?.trim()
        if (!title) return
        entry.titlePending = false
        entry.titleInput = undefined
        entry.title = title.slice(0, 100)
        await this.save()
      } else if (a.type === "archive" && !entry.live?.busy && entry.title) {
        entry.archived = !entry.archived
        if (entry === this.active) {
          await this.select(this.otherOpen(entry) ?? this.blank())
        } else await this.save()
      }
    } else await current.act(ctx, action)
    this.refresh()
  }
}
