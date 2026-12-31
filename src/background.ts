import { titleWorker } from "./titles"
import type { BackgroundHandler } from "quack"
import { displayPrompt, fields, text, type Fields } from "./wire"

type Port = Parameters<BackgroundHandler>[1]
type Request = { id: number, generation: number, method: string, thread: string }
type Live = {
  threadId: string
  turnId: string
  prompt: string
  permission: string
  cwd: string
  model: string
  effort: string
  stopping: boolean
  events: Fields[]
  chars: number
  patches: Map<string, Fields>
  approvals: Map<string | number, Fields>
}

// One adapter per project. Codex sees a single initialized connection, even
// when a new extension host starts its request numbering again at one.
export function createAdapter(): BackgroundHandler {
  let next = 0, generation = 0
  const titles = titleWorker(() => ++next)
  let initialized = false, attached = false
  let initializing: number | undefined
  const requests = new Map<number, Request>()
  const threads = new Map<string, Fields>()
  const running = new Map<string, Live>()
  const unread = new Map<string, string>()
  let loaded = false, dirty = false, markersChanged = false

  // Publish only state transitions. Streaming text never wakes a status observer.
  function publish(port: Port) {
    if (!dirty && !markersChanged) return
    let approvals = 0
    for (const live of running.values()) if (live.approvals.size) approvals++
    const counts = { running: running.size - approvals, approvals }
    let saved = false
    try {
      saved = port.setStatus(markersChanged ? { ...counts, unread: Object.fromEntries(unread) } : counts)
    } catch {
      // Invalid or oversized marker data must not interrupt a running turn.
      port.setStatus(counts)
    }
    dirty = markersChanged = false
    if (!saved && attached) port.post({ method: "quackie/statusError" })
  }

  function release(thread: string, port: Port) {
    if (!running.has(thread) && threads.delete(thread)) {
      port.send({ method: "thread/unsubscribe", id: ++next, params: { threadId: thread } })
    }
  }

  function ready(port: Port) {
    if (initializing === undefined) return
    attached = true
    for (const live of running.values()) {
      const { events, chars, patches, approvals, ...params } = live
      port.post({ method: "quackie/rejoin", params })
      for (const event of events) port.post(event)
      for (const event of patches.values()) port.post(event)
      for (const approval of approvals.values()) port.post(approval)
    }
    port.post({ id: initializing, result: { unread: Object.fromEntries(unread) } })
    initializing = undefined
  }

  function input(m: Fields, port: Port) {
    const method = text(m.method), p = fields(m.params)
    const thread = text(p.threadId)
    if (method === "quackie/title") return titles.start(p, port)
    if (method === "quackie/seen") {
      // A late acknowledgement must never clear a later reply.
      if (typeof p.turnId === "string" && unread.get(thread) === p.turnId) {
        unread.delete(thread)
        markersChanged = true
      }
      return
    }
    if (method === "initialize" && typeof m.id === "number") {
      initializing = m.id
      if (initialized) return ready(port)
      if (Array.from(requests.values()).some(r => r.method === method)) return
    } else if (method === "initialized") return
    else if (!method) {
      // Only a still-pending server request can be answered, exactly once.
      for (const live of running.values()) {
        if ((typeof m.id === "number" || typeof m.id === "string") && live.approvals.delete(m.id)) {
          dirty = true
          port.send(m)
          return
        }
      }
      return
    } else if (method === "turn/start") {
      const meta = threads.get(thread)
      if (!meta || running.has(thread)) {
        port.post({ id: m.id!, error: { message: "This conversation is not ready for a new turn." } })
        return
      }
      const prompt = Array.isArray(p.input) ? text(fields(p.input[0]).text) : ""
      const sandbox = fields(p.sandboxPolicy).type
      dirty = true
      if (unread.delete(thread)) markersChanged = true
      running.set(thread, {
        threadId: thread, turnId: "", prompt: displayPrompt(prompt), stopping: false,
        cwd: text(meta.cwd), model: text(p.model || meta.model), effort: text(p.effort || meta.effort),
        permission: sandbox === "dangerFullAccess" ? "full" : sandbox === "workspaceWrite" ?
          p.approvalsReviewer === "auto_review" ? "auto" : "ask" : "read",
        events: [], chars: 0, patches: new Map(), approvals: new Map(),
      })
    } else if (method === "turn/interrupt") {
      const live = running.get(thread)
      if (live) live.stopping = true
    } else if (method === "thread/unsubscribe") {
      if (running.has(thread)) return
      threads.delete(thread)
    }
    if (typeof m.id !== "number") return
    requests.set(++next, { id: m.id, generation, method, thread })
    port.send({ ...m, id: next })
  }

  function response(m: Fields, id: number, port: Port) {
    const req = requests.get(id)
    if (!req) return
    requests.delete(id)
    const r = fields(m.result)
    if (req.method === "initialize") {
      if (m.error) {
        if (initializing !== undefined) port.post({ id: initializing, error: m.error })
        initializing = undefined
      } else {
        initialized = true
        port.send({ method: "initialized" })
        ready(port)
      }
      return
    }
    const live = running.get(req.thread)
    if (req.method === "thread/start" || req.method === "thread/resume") {
      const id = text(fields(r.thread).id)
      if (id) {
        threads.set(id, { cwd: text(r.cwd), model: text(r.model), effort: text(r.reasoningEffort) })
        if (req.generation !== generation) release(id, port)
      }
    } else if (req.method === "turn/start" && live) {
      if (m.error) {
        running.delete(req.thread)
        dirty = true
        if (!attached) release(req.thread, port)
        if (attached && req.generation !== generation) port.post({ method: "turn/completed",
          params: { threadId: req.thread, turn: { id: live.turnId, status: "failed", error: m.error } } })
      } else {
        live.turnId = text(fields(r.turn).id) || live.turnId
        threads.set(req.thread, { cwd: live.cwd, model: live.model, effort: live.effort })
        if (attached && req.generation !== generation) port.post({ method: "turn/started",
          params: { threadId: req.thread, turn: { id: live.turnId } } })
      }
    } else if (req.method === "turn/interrupt" && m.error && live) {
      live.stopping = false
      if (attached && req.generation !== generation) port.post({ method: "quackie/interruptFailed",
        params: { threadId: req.thread, turnId: live.turnId, error: m.error } })
    }
    if (attached && req.generation === generation) port.post({ ...m, id: req.id })
  }

  function output(m: Fields, port: Port) {
    const method = text(m.method), p = fields(m.params)
    if (titles.output(m, port)) return
    if (!method && typeof m.id === "number") return response(m, m.id, port)
    const thread = text(p.threadId), live = running.get(thread)
    if (typeof m.id === "number" || typeof m.id === "string") {
      if (method !== "item/commandExecution/requestApproval" && method !== "item/fileChange/requestApproval") {
        port.send({ id: m.id, error: { code: -32601, message: "Unsupported request" } })
        return
      }
      if (!live || (live.turnId && live.turnId !== p.turnId) || live.approvals.size >= 8 ||
          p.grantRoot || JSON.stringify(m).length > 16000) {
        port.send({ id: m.id, result: { decision: "decline" } })
        return
      }
      live.approvals.set(m.id, m)
      dirty = true
    } else if (live) {
      const turn = fields(p.turn)
      if (live.turnId && (p.turnId || turn.id) && (p.turnId || turn.id) !== live.turnId) return
      if (method === "turn/started") live.turnId = text(turn.id)
      else if (method === "turn/completed") {
        running.delete(thread)
        dirty = true
        if (turn.status === "completed" && text(turn.id)) {
          unread.set(thread, text(turn.id))
          markersChanged = true
        }
        if (!attached) release(thread, port)
      } else if (method === "serverRequest/resolved") {
        if (live.approvals.delete(p.requestId as string | number)) dirty = true
      } else remember(live, method, p)
    }
    if (attached) port.post(m)
  }

  return (event, port) => {
    if (!loaded) {
      for (const [thread, revision] of Object.entries(port.savedStatus("unread") ?? {})) unread.set(thread, revision)
      loaded = true
    }
    if (event.type === "detach" || event.type === "attach") {
      generation++
      titles.detach(port)
      for (const id of threads.keys()) release(id, port)
      attached = false
      initializing = undefined
    } else if (event.type === "input") input(fields(event.message), port)
    else if (event.type === "output") output(fields(event.message), port)
    publish(port)
    return running.size > 0
  }
}

// Keep only presentation data for the current turn. Codex stores the durable
// history. Never retain command output or truncate a patch before approval.
function remember(live: Live, method: string, p: Fields) {
  const item = fields(p.item)
  const id = text(p.itemId || item.id)
  if (method === "item/started" && item.type === "fileChange") {
    if (live.patches.size < 16 && JSON.stringify(item).length <= 16000) live.patches.set(id, { method, params: p })
    return
  }
  const events = live.events
  if (method === "item/agentMessage/delta") {
    const previous = events.at(-1), last = fields(previous?.params)
    const merge = previous?.method === method && last.itemId === id
    if (merge) live.chars -= eventSize(events.pop()!)
    events.push({ method, params: { threadId: live.threadId, itemId: id,
      delta: ((merge ? text(last.delta) : "") + text(p.delta)).slice(-24000) } })
  } else if ((method === "item/started" || method === "item/completed") && item.type === "commandExecution") {
    events.push({ method, params: { threadId: live.threadId, item: { type: item.type, id,
      command: text(item.command).slice(0, 2000), status: text(item.status), exitCode: item.exitCode ?? null } } })
  } else if (method === "item/completed" && item.type === "agentMessage") {
    const previous = events.at(-1)
    if (previous?.method === "item/agentMessage/delta" && fields(previous.params).itemId === id) {
      live.chars -= eventSize(events.pop()!)
    }
    events.push({ method, params: { threadId: live.threadId, item: { type: item.type, id, text: text(item.text).slice(-24000) } } })
  } else return
  live.chars += eventSize(events.at(-1)!)
  while (events.length > 100 || live.chars > 32000) live.chars -= eventSize(events.shift()!)
}

function eventSize(event: Fields) {
  const params = fields(event.params), item = fields(params.item)
  return text(params.delta ?? item.text ?? item.command).length
}

export const handle = createAdapter()
