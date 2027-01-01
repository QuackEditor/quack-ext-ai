import { assert, test } from "quack/test"
import { titleInstruction, workspaceParams } from "./wire"

const folders = ["/work/api", "/work/site assets", "/other/lib"] as const

test("new and resumed chats see the approved workspace folders", () => {
  for (const method of ["thread/start", "thread/resume"]) {
    const params = { sandbox: "read-only", approvalPolicy: "on-request" }
    assert.equal(workspaceParams(method, params), params)
    assert.equal(workspaceParams(method, params, folders), {
      ...params, cwd: folders[0],
      developerInstructions: titleInstruction + "\n\nQuack workspace folders (paths only): " + JSON.stringify(folders),
    })
  }
})

test("only workspace-write turns get additional writable roots", () => {
  for (const type of ["workspaceWrite", "readOnly", "dangerFullAccess"]) {
    const params = { sandboxPolicy: { type }, threadId: "demo" }
    assert.equal(workspaceParams("turn/start", params, folders), {
      ...params, cwd: folders[0],
      sandboxPolicy: type === "workspaceWrite" ? { type, writableRoots: folders.slice(1) } : { type },
    })
    assert.equal(workspaceParams("turn/interrupt", params, folders), params)
  }
})
