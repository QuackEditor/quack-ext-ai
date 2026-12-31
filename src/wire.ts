import type { Json } from "quack"

export type Fields = { readonly [key: string]: Json }
export function fields(value?: Json): Fields {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {}
}
export function text(value?: Json): string { return typeof value === "string" ? value : "" }

export function displayPrompt(prompt: string) {
  const context = prompt.indexOf("\n\nAttached context:\n")
  if (context >= 0) prompt = prompt.slice(0, context) + "\n\n↳ Attached context"
  prompt = prompt.split("\n\nQuackie instructions:\n")[0]!
  const marker = "\n\nSelected text:\n"
  const at = prompt.indexOf(marker)
  return at < 0 ? prompt : prompt.slice(0, at) + "\n\n↳ Selection · " + (prompt.length - at - marker.length) + " chars"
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
