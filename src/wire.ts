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
