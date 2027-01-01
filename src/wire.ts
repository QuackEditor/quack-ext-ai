import type { Json } from "quack"

export type Fields = { readonly [key: string]: Json }
export function fields(value?: Json): Fields {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {}
}
export function text(value?: Json): string { return typeof value === "string" ? value : "" }

export const contextMarker = "\n\nAttached context:"
export const selectionMarker = "\n\nSelected text:\n"

export function displayPrompt(prompt: string) {
  const context = prompt.indexOf(contextMarker)
  const selection = prompt.indexOf(selectionMarker)
  const visible = (end: number) => prompt.slice(0, end).split("\n\nQuackie instructions:\n")[0]!
  if (selection >= 0 && (context < 0 || selection < context)) {
    return visible(selection) + "\n\n↳ Selection · " + (prompt.length - selection - selectionMarker.length) + " chars"
  }
  if (context < 0) return visible(prompt.length)
  // Older prompts only identify the first file unambiguously. New multi-file
  // prompts put all labels on the header line, before any file contents.
  const header = context + contextMarker.length
  const start = prompt[header] === "\n" ? header + 1 : header
  const end = prompt.indexOf("\n", start)
  const label = end < 0 ? "" : prompt.slice(start, end).trim()
  return visible(context) + "\n\n↳ " + (label || "Attached context")
}

const prefix = "# Chat title: "
export const titleInstruction = 'Required response format for this Quackie chat. The first line of your first response MUST be a chat title in this exact format: # Chat title: <short summary of the request>. Replace the placeholder with 3-6 words in the user’s language. Follow with a blank line and your answer. Omit the title on subsequent turns.'

// Reserve a distinct prefix so ordinary Markdown headings remain visible.
export function splitReply(raw: string, done: boolean) {
  if (!done && prefix.startsWith(raw)) return { body: "" }
  if (!raw.startsWith(prefix)) return { body: raw }
  const end = raw.indexOf("\n", prefix.length)
  if (end < 0 && !done) return { body: "" }
  const title = raw.slice(prefix.length, end < 0 ? undefined : end).trim().slice(0, 100)
  return { title, body: end < 0 ? "" : raw.slice(end + 1).replace(/^\s*?\n/, "") }
}

// A Codex session has one working directory. Keep it explicit on resume,
// and add the other approved roots only to workspace-write turns.
export function workspaceParams(method: string, params: Fields, folders?: readonly string[]): Fields {
  const cwd = folders?.[0]
  if (!cwd) return params
  if (method === "thread/start" || method === "thread/resume") {
    const roots = "Quack workspace folders (paths only): " + JSON.stringify(folders)
    return {
      ...params, cwd,
      developerInstructions: [text(params.developerInstructions) || titleInstruction, roots].join("\n\n"),
    }
  }
  if (method !== "turn/start") return params
  const policy = fields(params.sandboxPolicy)
  if (policy.type !== "workspaceWrite") return { ...params, cwd }
  return { ...params, cwd, sandboxPolicy: { ...policy, writableRoots: folders.slice(1) } }
}
