// Codex emits both project-relative paths and absolute paths under its cwd.
// Quack checks the resulting relative path against the project on disk.
export function projectLink(href: string, cwd: string) {
  const match = /^(.*?)(?:(?:#L|:)([1-9]\d{0,8})(?:[C:]([1-9]\d{0,8}))?(?:-L?\d+)?)?$/.exec(href)
  if (!match) return
  let path: string
  try { path = decodeURIComponent(match[1]!) } catch { return }
  if (!path || /[\\?#\x00-\x1f]/.test(path) || path.startsWith("//") || path.includes(":")) return
  if (path.startsWith("/")) {
    const base = cwd.replace(/\/+$/, "") + "/"
    if (!cwd.startsWith("/") || !path.startsWith(base)) return
    path = path.slice(base.length)
  }
  const parts: string[] = []
  for (const part of path.split("/")) {
    if (part === "..") {
      if (!parts.pop()) return
    } else if (part && part !== ".") parts.push(part)
  }
  if (!parts.length) return
  const position = match[2] ? { line: Number(match[2]) - 1, character: Number(match[3] || 1) - 1 } : undefined
  return { path: parts.join("/"), position }
}
