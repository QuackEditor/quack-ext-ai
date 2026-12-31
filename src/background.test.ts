import { assert, test } from "quack/test"
import type { Json } from "quack"
import { createAdapter } from "./background"
import { fields } from "./wire"

test("two live turns survive detach with fresh request IDs and one pending decision", () => {
  const handle = createAdapter()
  const sent: Json[] = [], posted: Json[] = []
  const updates: Json[] = []
  const port = { savedStatus: () => null, setStatus: (counts: Json) => { updates.push(counts); return true },
    send: (msg: Json) => sent.push(msg), post: (msg: Json) => posted.push(msg) }
  const input = (message: Json) => handle({ type: "input", message }, port)
  const output = (message: Json) => handle({ type: "output", message }, port)
  const attach = () => {
    handle({ type: "attach" }, port)
    input({ method: "initialize", id: 1 })
  }
  attach()
  output({ id: 1, result: {} })
  for (const [threadId, id] of [["a", 2], ["b", 4]] as const) {
    input({ method: "thread/start", id })
    output({ id, result: { thread: { id: threadId }, cwd: "/work" } })
    input({ method: "turn/start", id: id + 1, params: { threadId, input: [{ text: "Review " + threadId }] } })
    output({ id: id + 1, result: { turn: { id: threadId } } })
  }
  input({ method: "model/list", id: 6 })
  assert.ok(handle({ type: "detach" }, port))
  posted.length = 0
  const count = sent.length
  const params = { threadId: "b", turnId: "b", itemId: "msg" }
  for (const delta of ["one ", "two"]) output({ method: "item/agentMessage/delta", params: { ...params, delta } })
  const approval = { method: "item/commandExecution/requestApproval", id: 1, params: { ...params, command: "git status" } }
  assert.equal(updates.at(-1), { running: 2, approvals: 0 })
  assert.ok(output(approval))
  assert.equal(updates.at(-1), { running: 1, approvals: 1 })
  assert.equal(sent.length, count)
  assert.equal(posted, [])
  attach()
  assert.equal(sent.length, count)
  assert.equal(posted.map(m => fields(m).method ?? fields(m).id), [
    "quackie/rejoin", "quackie/rejoin", "item/agentMessage/delta", approval.method, 1,
  ])
  assert.equal(fields(fields(posted[2]).params).delta, "one two")
  assert.equal(posted[3], approval)
  input({ method: "model/list", id: 6 })
  assert.equal(fields(sent.at(-1)).id, 7)
  posted.length = 0
  output({ id: 6, result: { old: true } })
  assert.equal(posted, [])
  output({ id: 7, result: {} })
  assert.equal(posted, [{ id: 6, result: {} }])
  const decision = { id: 1, result: { decision: "decline" } }
  input(decision)
  input(decision)
  assert.equal(sent.slice(count + 1), [decision])
  assert.equal(updates.at(-1), { running: 2, approvals: 0 })
  assert.ok(handle({ type: "detach" }, port))
  const complete = (id: string) => output({ method: "turn/completed", params: { threadId: id, turn: { id } } })
  assert.ok(complete("a"))
  posted.length = 0
  attach()
  assert.equal(posted.map(m => fields(m).method ?? fields(m).id), ["quackie/rejoin", "item/agentMessage/delta", 1])
  assert.equal(complete("b"), false)
})

test("only successful unseen replies survive worker exit and late acknowledgements", () => {
  const updates: Json[] = [], posted: Json[] = [], sent: Json[] = []
  const handle = createAdapter()
  const port = {
    savedStatus: () => ({ a: "old", b: "other" }),
    setStatus: (counts: Json) => { updates.push(counts); return true },
    post: (msg: Json) => posted.push(msg), send: (msg: Json) => sent.push(msg),
  }
  const input = (message: Json) => handle({ type: "input", message }, port)
  const output = (message: Json) => handle({ type: "output", message }, port)
  handle({ type: "attach" }, port)
  input({ method: "initialize", id: 1 })
  output({ id: 1, result: {} })
  assert.equal(posted[0], { id: 1, result: { unread: { a: "old", b: "other" } } })
  input({ method: "thread/resume", id: 2, params: { threadId: "a" } })
  output({ id: 2, result: { thread: { id: "a" } } })
  input({ method: "turn/start", id: 3, params: { threadId: "a", input: [{ text: "Next" }] } })
  assert.equal(updates.at(-1), { running: 1, approvals: 0, unread: { b: "other" } })
  output({ id: 3, result: { turn: { id: "new" } } })
  handle({ type: "detach" }, port)
  assert.equal(output({ method: "turn/completed", params: { threadId: "a", turn: { id: "new", status: "completed" } } }), false)
  assert.equal(updates.at(-1), { running: 0, approvals: 0, unread: { a: "new", b: "other" } })
  handle({ type: "attach" }, port)
  input({ method: "initialize", id: 1 })
  const before = sent.length
  const ack = (turnId: string) => input({ method: "quackie/seen", params: { threadId: "a", turnId } })
  ack("old")
  assert.equal(updates.length, 2)
  ack("new")
  assert.equal(updates.at(-1), { running: 0, approvals: 0, unread: { b: "other" } })
  assert.equal(sent.length, before)
})

test("title turns are ephemeral and never publish chat activity", () => {
  const handle = createAdapter()
  const sent: Json[] = [], posted: Json[] = [], updates: Json[] = []
  const port = { savedStatus: () => null, setStatus: (counts: Json) => { updates.push(counts); return true },
    send: (msg: Json) => sent.push(msg), post: (msg: Json) => posted.push(msg) }
  const output = (message: Json) => handle({ type: "output", message }, port)
  const model = "gpt-6-luna", threadId = "temporary"
  handle({ type: "input", message: { method: "quackie/title", params: { key: 7, model, input: "Explain" } } }, port)
  assert.equal(fields(fields(sent[0]).params).ephemeral, true)
  output({ id: 1, result: { thread: { id: threadId } } })
  assert.equal(fields(fields(sent[1]).params).effort, "low")
  output({ id: 2, result: { turn: { id: "title" } } })
  output({ method: "item/completed", params: { threadId, item: { type: "agentMessage", text: "Window layout" } } })
  output({ method: "turn/completed", params: { threadId, turn: { id: "title", status: "completed" } } })
  assert.equal(posted, [{ method: "quackie/title", params: { key: 7, title: "Window layout" } }])
  assert.equal(fields(sent.at(-1)).method, "thread/unsubscribe")
  assert.equal(updates, [])
})
