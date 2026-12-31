import { registerSettings, target, type Ask, type Attachment } from "./context"
import { guarded, registerTools } from "./tools"
import { Chat, type Category } from "./chat"
import { accounts, commands, inlineHints, ui, webviews, type WebView, type InlineHintContext, type InlineHint } from "quack"
import { fill, frame, gapAt, recentChange, reusable, rewrite, route, type Change, type Frame } from "./completion"
import { complete, failure } from "./deepseek"
import { editPatterns, excluded, patterns } from "./privacy"

interface Snapshot {
  expiry: number
  changedAt: number
  frame: Frame
  path?: string
  language: string
  indentUnit?: string
  change?: Change
  suggestion?: string
}

export function activate(): void {
  registerSettings()
  registerTools(registerChat())
  registerCompletions()
}

function registerChat(): Ask {
  const queued = new WeakMap<WebView, Attachment[]>()
  const sessions = new Map<WebView, Chat>()
  const pending = new WeakMap<WebView, Category>()
  for (const [command, category] of [["nextRunning", "running"], ["nextApproval", "approvals"], ["nextUnread", "unread"]] as const) {
    commands.register(command, {
      async run(ctx) {
        const view = await ctx.showWebView("chat", { location: "existing" })
        const chat = sessions.get(view)
        if (chat) await chat.cycle(category)
        else pending.set(view, category)
      },
    })
  }
  webviews.register("chat", {
    async onOpen(_, view) {
      const current = sessions.get(view)
      if (current) return current.refresh()
      const chat = new Chat(view, pending.get(view))
      pending.delete(view)
      sessions.set(view, chat)
      view.onDispose(() => {
        sessions.delete(view)
        chat.dispose()
      })
      for (const part of queued.get(view) ?? []) chat.attach(part)
      queued.delete(view)
      await chat.connect()
    },
    onMessage(ctx, view, action) {
      return sessions.get(view)?.act(ctx, action)
    },
  })
  const ask: Ask = async (ctx, part) => {
    if (!part.content || part.content.length > 24000) return ui.notify("Choose a nonempty selection up to 24,000 characters.", "warning")
    const view = await ctx.showWebView("chat", { location: "right" })
    const chat = sessions.get(view)
    if (chat) chat.attach(part)
    else queued.set(view, [...queued.get(view) ?? [], part])
  }
  commands.register("ask", { run: ctx => guarded(ctx, async () => ask(ctx, await target(ctx))) })
  commands.register("chat", { async run(ctx) { await ctx.showWebView("chat") } })
  commands.register("chatTab", {
    async run(ctx) { await ctx.showWebView("chat", { location: "tab" }) },
  })
  return ask
}

function registerCompletions(): void {
  // One extension instance per project. Keep only the most recent window
  // in each of a few drafts. No code, history or responses go into storage.
  const history = new Map<string, Snapshot>()
  function forget(id: string) {
    const snapshot = history.get(id)
    if (snapshot) clearTimeout(snapshot.expiry)
    history.delete(id)
  }
  let generation = 0
  let retryAfter = 0
  const clear = () => {
    generation++
    retryAfter = 0
    for (const id of history.keys()) forget(id)
  }
  commands.register("setKey", { async run(ctx) {
    const login = await ctx.signIn("deepseek")
    if (login) {
      clear()
      if (!login.sessionOnly) await ui.notify("DeepSeek key set. Select Quackie under Project tools → Inline hint provider.")
    }
  } })
  commands.register("removeKey", { async run(ctx) {
    if (!await ctx.pick([
      { label: "Cancel", value: false },
      { label: "Remove key from all projects", value: true },
    ], { title: "Remove shared DeepSeek key?" })) return
    await accounts.signOut("deepseek")
    clear()
    await ui.notify("Removed the shared DeepSeek key.")
  } })
  commands.register("ignore", { async run(ctx) {
    if (await editPatterns(ctx)) {
      clear()
      await ui.notify("Updated Quackie exclusions for this project.")
    }
  } })

  async function provide(ctx: InlineHintContext): Promise<InlineHint[]> {
    const { signal, trigger, draftId, path, language } = ctx
    const manual = trigger === "manual"
    const token = ++generation
    const active = () => token === generation && !signal.aborted
    const now = Date.now()
    if (!manual && now < retryAfter) return []
    if (excluded(path, await patterns())) {
      forget(draftId)
      return []
    }
    if (!active()) return []
    if (!await accounts.current("deepseek")) {
      if (!active()) return []
      clear()
      if (manual) await ui.notify("Run Quackie: Set DeepSeek API key first.")
      return []
    }
    if (!active()) return []
    const data = await ctx.readLines({ beforeLines: 300, afterLines: 300 })
    if (!active()) return []
    const current = frame(ctx, data)
    if (!current) return []
    const prev = history.get(draftId)
    const last = prev && prev.path === path && prev.language === language && prev.indentUnit === ctx.indentUnit ? prev : undefined
    const observed = last && recentChange(last.frame, current)
    const recent = last && now - last.changedAt < 30000 ? last.change : undefined
    // Keep the original name through pauses while typing its replacement.
    const change = observed && recent && recent.line === observed.line && recent.to === observed.from
      ? { ...observed, from: recent.from } : observed ?? recent
    forget(draftId)
    const snapshot: Snapshot = {
      path, language, indentUnit: ctx.indentUnit, frame: current, change, changedAt: observed ? now : last?.changedAt ?? 0,
      expiry: setTimeout(() => history.delete(draftId), 45000),
    }
    history.set(draftId, snapshot)
    if (history.size > 6) forget(history.keys().next().value!)
    const job = route(current, change, last?.frame, manual)
    if (!manual && job.kind === "fill" && last?.suggestion) {
      const remaining = reusable(last.frame, current, last.suggestion)
      if (remaining !== undefined) {
        snapshot.suggestion = remaining
        return remaining.trim() ? [{ text: remaining }] : []
      }
    }
    if (!manual && job.kind === "fill" && !job.prompt.trim()) return []
    try {
      const text = await complete(job, language, signal)
      if (!active()) return []
      retryAfter = 0
      const hint = typeof text !== "string" ? fill(gapAt(current), text.insert, ctx)
        : job.kind === "fill" ? fill(job, text, ctx) : rewrite(job, text, ctx.position)
      if (!hint) return []
      if (!hint.range) snapshot.suggestion = hint.text
      return [hint]
    } catch (e) {
      if (active()) {
        retryAfter = Date.now() + 30000
        if (manual) await ui.notify(failure(e), "warning")
      }
      return []
    }
  }
  inlineHints.register({ provide })
}
