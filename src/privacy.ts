import { storage, ui, type CommandContext } from "quack"

const sensitive = [
  ".env*", "*.env", "*.env.*", ".netrc", ".npmrc", ".pypirc", ".git-credentials",
  ".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".git", "secrets", ".secrets", "secrets.*",
  "*.gpg", "*.asc", "*.kdbx", ".config/gcloud/**", "**/.config/gcloud/**",
  "*.pem", "*.key", "*.p12", "*.pfx", "*.jks", "*.keystore", "*.secret", "*.secrets",
  "id_rsa*", "id_ed25519*", "id_ecdsa*", "id_dsa*", "credentials", "credentials.*",
  "service-account*.json", "service_account*.json", "*-firebase-adminsdk-*.json",
]

// Glob matching with one backtracking point. At path level ** spans
// directories. Within a component * spans characters and ? matches one.
function glob(text: string | string[], rule: string | string[]): boolean {
  const wildcard = typeof rule === "string" ? "*" : "**"
  let i = 0, j = 0, star = -1, start = 0
  while (i < text.length) {
    const part = rule[j]
    if (part === wildcard) {
      star = j++
      start = i
    } else if (part !== undefined && (typeof rule === "string"
      ? part === "?" || part === text[i] : glob(text[i]!, part))) {
      i++
      j++
    } else if (star >= 0) {
      j = star + 1
      i = ++start
    } else return false
  }
  while (rule[j] === wildcard) j++
  return j === rule.length
}

function matches(parts: string[], rule: string): boolean {
  if (!rule.includes("/")) return parts.some(part => glob(part, rule))
  return glob(parts, rule.replace(/^\//, "").replace(/\/$/, "/**").split("/"))
}

export function excluded(path: string | undefined, rules: string[]): boolean {
  if (!path) return false
  const parts = path.toLowerCase().split("/")
  return sensitive.some(rule => matches(parts, rule)) ||
    rules.some(rule => matches(parts, rule.toLowerCase()))
}

export async function patterns(): Promise<string[]> {
  const values = await storage.project.get("ignore")
  if (values === null) return []
  if (!Array.isArray(values) || values.length > 64 ||
    !values.every(v => typeof v === "string" && v.length <= 160)) {
    throw new Error("Cannot read project ignore patterns")
  }
  return values as string[]
}

export async function editPatterns(ctx: CommandContext): Promise<boolean> {
  const rules = await patterns()
  const choice = await ctx.pick([
    { label: "Add pattern", value: -1 },
    ...rules.map((rule, i) => ({ label: "Remove " + rule, value: i })),
  ], { title: "Quack AI • Ignore in this project" })
  if (choice === undefined) return false
  if (choice < 0) {
    const rule = (await ctx.prompt({ title: "Ignore a path or glob (e.g. private/**)" }))?.trim()
    if (!rule || rules.includes(rule)) return false
    if (rule.length > 160 || rules.length >= 64 || rule.startsWith("!") || rule.includes("\\")) {
      await ui.notify("Use up to 64 patterns of 160 characters, with / separators and no negation.", "warning")
      return false
    }
    rules.push(rule)
  } else rules.splice(choice, 1)
  await storage.project.set("ignore", rules)
  return true
}
