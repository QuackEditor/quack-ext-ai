import { assert, test } from "quack/test"
import type { Json } from "quack"
import { createAdapter } from "./background"
import { fields } from "./wire"

test("two live turns survive detach with fresh request IDs and one pending decision", () => {
  const handle = createAdapter()
  const sent: Json[] = [], posted: Json[] = []
  const port = { send: (msg: Json) => sent.push(msg), post: (msg: Json) => posted.push(msg) }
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
  assert.ok(output(approval))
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
  assert.ok(handle({ type: "detach" }, port))
  const complete = (id: string) => output({ method: "turn/completed", params: { threadId: id, turn: { id } } })
  assert.ok(complete("a"))
  posted.length = 0
  attach()
  assert.equal(posted.map(m => fields(m).method ?? fields(m).id), ["quackie/rejoin", "item/agentMessage/delta", 1])
  assert.equal(complete("b"), false)
})
