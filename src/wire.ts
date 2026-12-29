import type { Json } from "quack"

export type Fields = { readonly [key: string]: Json }
export function fields(value?: Json): Fields {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : {}
}
export function text(value?: Json): string { return typeof value === "string" ? value : "" }

export function displayPrompt(prompt: string) {
  const marker = "\n\nSelected text:\n"
  const at = prompt.indexOf(marker)
  return at < 0 ? prompt : prompt.slice(0, at) + "\n\n↳ Selection · " + (prompt.length - at - marker.length) + " chars"
}
