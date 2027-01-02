import type { AsideThread, PermissionMode, RequestId, SessionEvent, SessionId } from "@mendcode/protocol"

/**
 * `/btw` as a hidden side session (docs/btw.md): a child of the main session with its model. Beside a session with full access it
 * works with the same tools; beside any other it runs the read-only `explore` agent. It retries the provider like any turn, and says
 * which model answered. The panel's thread is built from the side session's events; nothing of it enters the main session.
 */

/** The agent of a side session that only reads: read, search, list, shell and the web, no edits. */
export const ASIDE_READ_AGENT = "explore"
/** The agent beside a session with full access: every tool a sub-agent gets (files, shell, the computer, the browser, memory, other sessions). */
export const ASIDE_FULL_AGENT = "general"
/** The thread keeps this many entries (questions, answers, tool lines); the oldest go first. */
const MAX_ENTRIES = 64
const MAX_TEXT = 24_000
/** What a tool printed, as the panel shows it: its first lines, for the newest question's first tools. The whole thread is published at every step, so this stays small. */
const OUTPUT_LINES = 12
const OUTPUT_CHARS = 800
const OUTPUT_TOOLS = 8

/** The first lines of `text` and how many it has; nothing for an empty result. */
export function asideOutput(text: string): { output: string; lines: number } | undefined {
  const clean = text.trimEnd()
  if (!clean.trim()) return undefined
  let lines = 1
  for (let at = clean.indexOf("\n"); at >= 0; at = clean.indexOf("\n", at + 1)) lines++
  return { output: clean.slice(0, OUTPUT_CHARS * 4).split("\n").slice(0, OUTPUT_LINES).map((line) => line.slice(0, 200)).join("\n").slice(0, OUTPUT_CHARS), lines }
}

export const ASIDE_BRIEF = [
  "You are the side chat (/btw) of a coding session the user is running in parallel. The <session> blocks below show that session's",
  "transcript, read-only: it keeps running, and nothing you say or do enters it. Answer the user's side questions about it. A block",
  "that starts with … is the recent part of a longer session, and tool results in it are cut: read the file or run the command to",
  "see the rest, and say so when what you were not shown matters.",
  "Check facts with your tools before answering. Be brief and direct. Answer in the language the user writes in this session.",
].join(" ")

/** What the side chat may do, told with the first question and again when it changes. */
export const ASIDE_READS = [
  "In this side chat you only read: read files, search and run read-only commands (git status, git log, git diff, ls). Never",
  "change files, install, commit, push or start long-running processes: the main session may be editing the same files. A command",
  "that needs approval is refused here: say what the user can run instead. Show a change you suggest as a ```diff block with the file and line before it.",
].join(" ")
export const asideActs = (main: SessionId) => [
  "In this side chat you have the user's full access and the tools of a normal session: files, shell, the computer (screen, apps, clicks,",
  "keys), the browser, the web, memory and other sessions. Use them when the user asks for something to be done, and never say you",
  "cannot before looking for the tool (`tool_search` finds the ones not listed). Recall memory and earlier sessions when the question is",
  `about something you were not shown; this session is ${main}, and the \`sessions\` tool reads its older part. A question gets an answer, not a change.`,
  "Before changing a file, check that the main session is not working on it; if it is, say so instead of editing it. You cannot ask the user mid-answer: end with the question.",
].join(" ")

const sideKey = (main: SessionId) => `aside.session:${main}`
const mainKey = (side: SessionId) => `aside.main:${side}`
const seenKey = (main: SessionId) => `aside.seen:${main}`
const toldKey = (main: SessionId) => `aside.told:${main}`

/** `cleared`: `/btw clear` stopped it; its end publishes nothing and the side session is deleted. */
type Live = { main: SessionId; thread: AsideThread; items: Map<string, number>; started: Map<string, number>; done(thread: AsideThread): void; cleared?: true }

export function createAsideSessions(deps: {
  meta: { get(key: string): string | undefined; set(key: string, value: string): void }
  hasSession(id: SessionId): boolean
  directory(id: SessionId): string | undefined
  /** A new hidden child of `main` in `directory`. */
  create(main: SessionId, directory: string): SessionId
  /** Puts on the side session the agent that acts, or the one that only reads. */
  agent(side: SessionId, acts: boolean): void
  /** Puts the side chat's model on the side session and returns its label for the panel. */
  model(main: SessionId, side: SessionId, acts: boolean): string | undefined
  /** The main session's transcript after `afterSeq` (the last part of it when there is a lot), the last seq it covers, and whether its start was cut. */
  transcript(main: SessionId, afterSeq: number): { text: string; seq: number; cut: boolean }
  now(): number
  permission(main: SessionId): PermissionMode
  /** `question` is what the user wrote of `text`; `attended`, that a person asked it from their own terminal; `away`, that it came from elsewhere. */
  submit(side: SessionId, text: string, mode: PermissionMode, question: string, attended: boolean, away: boolean): Promise<void>
  cancel(side: SessionId): Promise<void>
  deny(side: SessionId, requestId: RequestId, reason: string): void
  remove(side: SessionId): void
  /** The same, once the turn that just ended has let the session go. */
  removeLater(side: SessionId): void
  /** The panel's thread for `main`: read, and written (published to the terminals; `persist` saves it to disk). */
  thread(main: SessionId): AsideThread
  save(main: SessionId, thread: AsideThread, persist: boolean): void
  redact(text: string): string
}) {
  const live = new Map<SessionId, Live>()

  const sideOf = (main: SessionId): SessionId | undefined => {
    const side = deps.meta.get(sideKey(main)) as SessionId | undefined
    return side && deps.hasSession(side) ? side : undefined
  }

  /** The line under the thread while the answer runs (a tool, a retry); none clears it. */
  function setStatus(entry: Live, status?: string) {
    const { status: _status, ...rest } = entry.thread
    entry.thread = status ? { ...rest, status: status.slice(0, 300) } : rest
  }

  function publish(entry: Live, persist: boolean) {
    if (entry.cleared) return
    const messages = entry.thread.messages
    if (messages.length > MAX_ENTRIES) {
      const drop = messages.length - MAX_ENTRIES
      messages.splice(0, drop)
      for (const [item, index] of entry.items) entry.items.set(item, index - drop)
    }
    deps.save(entry.main, { ...entry.thread, messages: messages.map((message) => ({ ...message })) }, persist)
  }

  function finish(side: SessionId, entry: Live, error?: string) {
    live.delete(side)
    setStatus(entry)
    entry.thread = { ...entry.thread, busy: false, ...(error ? { error: error.slice(0, 500) } : {}) }
    publish(entry, true)
    entry.done(entry.thread)
    if (entry.cleared) deps.removeLater(side)
  }

  return {
    /** Whether `id` is a side session (the engine runs it as a child: no orientation, no recall, the agent's tools). */
    isAside: (id: SessionId) => Boolean(deps.meta.get(mainKey(id))),
    /** The side session of `main`, when it has one. */
    sideOf,
    busy: (main: SessionId) => [...live.values()].some((entry) => entry.main === main),

    /** Asks the side session; resolves with the thread once its turn ends. */
    async ask(main: SessionId, question: string, attended = false, away = false): Promise<AsideThread> {
      const directory = deps.directory(main)
      if (!directory) throw new Error("unknown session")
      let side = sideOf(main)
      // A session moved to another folder (/cd) gets a side session there.
      if (side && deps.directory(side) !== directory) side = undefined
      const fresh = !side
      if (!side) {
        side = deps.create(main, directory)
        deps.meta.set(sideKey(main), side)
        deps.meta.set(mainKey(side), main)
        deps.meta.set(seenKey(main), "0")
      }
      const permission = deps.permission(main)
      const acts = permission === "full"
      deps.agent(side, acts)
      const model = deps.model(main, side, acts)
      const told = acts ? "acts" : "reads"
      const allowed = fresh || deps.meta.get(toldKey(main)) !== told ? `${acts ? asideActs(main) : ASIDE_READS}\n\n` : ""
      deps.meta.set(toldKey(main), told)
      const update = deps.transcript(main, Number(deps.meta.get(seenKey(main)) ?? 0))
      deps.meta.set(seenKey(main), String(update.seq))
      const block = fresh ? `<session>\n${update.text || "(nothing yet)"}\n</session>` : update.text ? `<session_update>\n${update.text}\n</session_update>` : "(the session has nothing new)"
      const prompt = `${fresh ? `${ASIDE_BRIEF}\n\n` : ""}${allowed}${block}\n\nSide question: ${question}`
      const previous = deps.thread(main)
      const { error: _error, status: _status, ...kept } = previous
      // What the side chat has seen of the main session so far: grows with each update, starts over with a new side session.
      const context = { ...(fresh ? {} : kept.context ?? {}), seen: (fresh ? 0 : kept.context?.seen ?? 0) + update.text.length, cut: (fresh ? false : kept.context?.cut ?? false) || update.cut }
      const entry: Live = { main, thread: { ...kept, messages: [...kept.messages.map(({ output: _output, lines: _lines, ...message }) => message), { role: "user", text: question }], busy: true, context, ...(model ? { model } : {}) }, items: new Map(), started: new Map(), done: () => undefined }
      const ended = new Promise<AsideThread>((resolve) => { entry.done = resolve })
      live.set(side, entry)
      publish(entry, true)
      try {
        await deps.submit(side, prompt, permission, question, attended, away)
      } catch (error) {
        finish(side, entry, error instanceof Error ? error.message : String(error))
      }
      return ended
    },

    /** Stops a running answer; `forget` also deletes the side session (its history goes with it). */
    async clear(main: SessionId, forget: boolean) {
      const side = sideOf(main)
      if (!side) return
      if (forget) deps.meta.set(sideKey(main), "")
      const running = live.get(side)
      if (running) {
        if (forget) running.cleared = true
        await deps.cancel(side)
      } else if (forget) deps.remove(side)
    },

    observe(event: SessionEvent) {
      const entry = live.get(event.sessionId)
      if (!entry) return
      const messages = entry.thread.messages
      switch (event.type) {
        case "item.started": {
          if (event.kind === "agent_message") {
            entry.items.set(event.itemId, messages.push({ role: "assistant", text: "" }) - 1)
            setStatus(entry)
          } else if (event.kind === "tool_call") {
            const tool = typeof event.meta?.tool === "string" ? event.meta.tool.replace(/\s+/g, " ").trim() : "tool"
            entry.items.set(event.itemId, messages.push({ role: "tool", text: tool.slice(0, 200), status: "running" }) - 1)
            entry.started.set(event.itemId, deps.now())
            setStatus(entry, `Running ${tool.split(":")[0]!.trim()}…`)
          } else if (event.kind === "reasoning") setStatus(entry, "Thinking…")
          else return
          return publish(entry, false)
        }
        case "item.delta": {
          const index = entry.items.get(event.itemId)
          if (index === undefined || messages[index]?.role !== "assistant") return
          messages[index]!.text = (messages[index]!.text + event.text).slice(0, MAX_TEXT)
          return publish(entry, false)
        }
        case "item.completed": {
          const index = entry.items.get(event.itemId)
          if (index === undefined || !messages[index]) return
          entry.items.delete(event.itemId)
          const message = messages[index]!
          if (message.role === "assistant") message.text = deps.redact((event.text ?? message.text).trim()).slice(0, MAX_TEXT)
          else {
            message.status = event.status === "ok" ? "ok" : "error"
            message.ms = Math.max(0, deps.now() - (entry.started.get(event.itemId) ?? deps.now()))
            const printed = event.text && messages.filter((other) => other.output !== undefined).length < OUTPUT_TOOLS ? asideOutput(deps.redact(event.text.slice(0, 16_000))) : undefined
            if (printed) Object.assign(message, printed)
          }
          entry.started.delete(event.itemId)
          setStatus(entry)
          return publish(entry, false)
        }
        case "usage.recorded": {
          // The side model's last prompt: what it read this call, and how much of it the provider served from its cache.
          const tokens = event.input + event.cacheRead + event.cacheWrite
          entry.thread = { ...entry.thread, context: { seen: 0, cut: false, ...entry.thread.context, tokens, cached: event.cacheRead } }
          return publish(entry, false)
        }
        case "turn.retrying":
          setStatus(entry, `Retrying (attempt ${event.attempt}): ${event.message}`)
          return publish(entry, false)
        case "server.request":
          // Nobody answers an approval in the side chat: the request is refused and the model says what to run instead.
          messages.push({ role: "tool", text: "needed approval: refused in the side chat", status: "error" })
          deps.deny(event.sessionId, event.requestId, "The side chat cannot ask for approval. Do not retry: answer with what you know and tell the user what to run in the main chat.")
          return publish(entry, false)
        case "turn.completed":
          return finish(event.sessionId, entry)
        case "turn.failed":
          return finish(event.sessionId, entry, event.error.message)
        case "turn.cancelled":
          return finish(event.sessionId, entry, "Side chat stopped")
        case "turn.interrupted":
          return finish(event.sessionId, entry, "Side chat interrupted")
      }
    },
  }
}
export type AsideSessions = ReturnType<typeof createAsideSessions>
