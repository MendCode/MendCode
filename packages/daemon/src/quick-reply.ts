import { redactSecrets, type QueueId, type SessionEvent, type SessionId } from "@mendcode/protocol"
import { foldThread } from "./agent-progress"

/**
 * A short answer to a message written while a turn runs (feature `quick_replies`, docs/sessions.md, "Answers while it works").
 * The chat's own model answers from a copy of the conversation (`EnginePort.sideAnswer`), as if it had paused for a moment: no tools,
 * nothing added to the conversation. The message still goes to the running agent as always, which is told what was answered
 * (`side-notes.ts`). An engine that has no such copy gives no answer; no other model stands in for it.
 */
export const QUICK_REPLY = {
  /** A step that ends this soon lets the agent read the message itself: no call is made. */
  waitMs: 1_500,
  /** The agent has read the message and works on without a word: asked once more after this. */
  secondWaitMs: 4_500,
  timeoutMs: 20_000,
  tailEvents: 400,
  steps: 8,
  taskChars: 600,
  todoChars: 600,
  messageChars: 4_000,
  answerChars: 900,
} as const

const RULES = [
  "[MendCode: this goes to a copy of you. The original keeps working on the task and is not interrupted.]",
  "The user just wrote the message at the end. Answer it now as yourself (\"I\"), as if you had paused for a moment, from this conversation and the facts below.",
  "- The task is still running. Never say that something is done, fixed, tested or solved unless a result you can see above shows exactly that; a step named as running has not ended.",
  "- When you do not know, or it depends on a step that has not ended, say so plainly.",
  "- Do not call any tool: none runs here. Do not say you are doing or will have done something new. A request or a correction is noted, and you take it up when you read the message (see Delivery).",
  "- One to four short sentences, plain text.",
].join("\n")

type Event = SessionEvent
const clip = (text: string, length: number) => (text.length > length ? `${text.slice(0, Math.max(0, length - 1))}…` : text)
const ENDS = new Set<string>(["turn.completed", "turn.cancelled", "turn.interrupted", "turn.failed"])

/** What became of a message since it was queued, from the session's events after it. */
export function messageState(events: readonly Event[], message: { queueId: string; messageId?: string | undefined; text: string; displayText?: string | undefined }): "waiting" | "read" | "settled" {
  let waiting = true
  let shown = false
  const texts = [message.text, message.displayText]
  for (const event of events) {
    // The turn it met is over: the message starts (or started) a turn of its own, which answers it.
    if (ENDS.has(event.type)) return "settled"
    // Rewritten while it waited: an answer to the old words would stand under the new ones.
    if (event.type === "queue.edited" && event.queueId === message.queueId) return "settled"
    if (event.type === "item.started" && event.kind === "user_message" && event.itemId === message.messageId) shown = true
    if (event.type === "item.completed" && event.text !== undefined && texts.includes(event.text)) shown = true
    if (event.type === "queue.changed") waiting = event.queue.some((entry) => entry.queueId === message.queueId)
    // The agent speaks after it read the message: that is the answer.
    else if (!waiting && event.type === "item.started" && event.kind === "agent_message" && event.meta?.agentParent === undefined) return "settled"
  }
  // Out of the queue and never shown in the chat: the user took it back.
  return waiting ? "waiting" : shown ? "read" : "settled"
}

const MODEL_ITEMS = new Set(["tool_call", "agent_message", "reasoning"])
const minutesText = (ms: number) => (ms < 60_000 ? "less than a minute" : `${Math.round(ms / 60_000)} min`)

/** Lines of a request compared with what the agent read; it is cut to `taskChars` afterwards. */
const SHARED_LINES = 400

/**
 * The lines of `shown` that stand in `sent`, both in one order, up to the one that passes `chars`: of every way to pair them, the one that
 * keeps the most text. A line only the chat shows, or one a file repeats, never costs the rest of the request its place.
 */
function sharedLines(shown: string, sent: string, chars: number) {
  type Chain = { line: string; size: number; before: Chain | undefined }
  const read = new Set(sent.split("\n"))
  const wanted = shown.split("\n").filter((line) => line.trim() && read.has(line)).slice(0, SHARED_LINES)
  const known = new Set(wanted)
  const lines = sent.split("\n").filter((line) => known.has(line))
  /** The best pairing so far that ends on each line of `lines`. */
  const ending: Array<Chain | undefined> = lines.map(() => undefined)
  let best: Chain | undefined
  for (const line of wanted) {
    let before: Chain | undefined
    for (let at = 0; at < lines.length; at++) {
      const here = ending[at]
      const size = (before?.size ?? 0) + line.length
      if (lines[at] === line && size > (here?.size ?? 0)) {
        ending[at] = { line, size, before }
        if (size > (best?.size ?? 0)) best = ending[at]
      }
      if (here && here.size > (before?.size ?? 0)) before = here
    }
  }
  const found: string[] = []
  for (let chain = best; chain; chain = chain.before) found.unshift(chain.line)
  let length = 0
  const end = found.findIndex((line) => (length += line.length + 1) > chars)
  return found.slice(0, end < 0 ? found.length : end + 1).join("\n")
}

/** When the agent's model last wrote something: its call read or wrote the prompt cache then. */
export const lastModelAt = (events: readonly Event[]) => events.findLast((event) => event.type === "item.started" && MODEL_ITEMS.has(event.kind) && event.meta?.agentParent === undefined)?.at

/**
 * The question for the copy: the rules, what happened since the last thing the copy can see (its conversation ends at the agent's latest
 * request) and the message. About 1,000 tokens at most besides the message.
 */
export function quickReplyPrompt(input: { events: readonly Event[]; messages: readonly string[]; /** Quick answers the agent has not read, so the copy has not either. */ told?: ReadonlyArray<{ message: string; answer: string }>; title?: string | undefined; afterStep: boolean; read: boolean; now: number }): string {
  const start = input.events.findLastIndex((event) => event.type === "turn.started")
  const thread = new Set<string>()
  const own = input.events.slice(Math.max(0, start)).filter((event) => {
    if (event.type === "item.started" && typeof event.meta?.agentParent === "string") thread.add(event.itemId)
    return !("itemId" in event) || !thread.has(event.itemId as string)
  })
  /** What the agent read of a message whose record shows something else: a part marked `ignored` is only shown and must reach no model. */
  const read = (itemId: string, shown: string) => {
    const opening = input.events[start]
    const sent = input.events.findLast((event): event is Added => event.type === "queue.added" && (event.messageId === itemId || opening?.type === "turn.started" && event.queueId === opening.queueId))?.text ?? ""
    // As it stands there, or what the agent read itself: never pieced together from what is shown.
    if (sent.includes(shown)) return shown
    if (sent.length <= QUICK_REPLY.taskChars) return sent
    // Files and instructions stand around the request: the lines the chat shows, where the agent read them.
    const request = sharedLines(shown, sent, QUICK_REPLY.taskChars)
    if (request) return request
    const half = Math.floor((QUICK_REPLY.taskChars - 3) / 2)
    return `${sent.slice(0, half).replace(/[\uD800-\uDBFF]$/, "")}\n…\n${sent.slice(-half).replace(/^[\uDC00-\uDFFF]/, "")}`
  }
  const facts = foldThread(own.map((event) => event.type === "item.completed" && event.authorityText !== undefined ? { ...event, text: read(event.itemId, event.text ?? "") } : event))
  const began = start >= 0 ? input.events[start]!.at : facts.startedAt
  const running = new Map<string, { title: string; at: number }>()
  for (const event of own) {
    if (event.type === "item.started" && event.kind === "tool_call") running.set(event.itemId, { title: String(event.meta?.tool ?? "a tool"), at: event.at })
    else if (event.type === "item.completed") running.delete(event.itemId)
  }
  const steps = facts.steps.slice(-QUICK_REPLY.steps)
  return [
    RULES,
    `Your task:\n${clip((start >= 0 ? facts.prompt : "") || input.title || "(not recorded)", QUICK_REPLY.taskChars)}`,
    ...(began !== undefined ? [`Working for: ${minutesText(input.now - began)}, ${facts.tools} tool calls`] : []),
    `Latest steps, oldest first:\n${steps.length ? steps.map((step) => `- ${step}`).join("\n") : "(none yet)"}`,
    `Running now, not ended:\n${running.size ? [...running.values()].slice(-QUICK_REPLY.steps).map((step) => `- ${clip(redactSecrets(step.title).text, 160)} (for ${minutesText(input.now - step.at)})`).join("\n") : "- your own next answer or step"}`,
    ...(facts.todos ? [`Todo list:\n${clip(facts.todos, QUICK_REPLY.todoChars)}`] : []),
    `Delivery: ${input.read ? "you have read the message and keep working" : input.afterStep ? "you read the message when the current step ends" : "you read the message when the current answer is finished"}`,
    ...(input.told?.length ? [`Already told to the user while you worked:\n${input.told.map((note) => `- to "${clip(note.message, 200)}": ${note.answer}`).join("\n")}`] : []),
    `The user just wrote:\n${clip(input.messages.join("\n\n"), QUICK_REPLY.messageChars)}`,
    "Answer now, in the same language as what the user just wrote.",
  ].join("\n\n")
}

/** One short paragraph, bounded and without secrets. */
export const quickReplyText = (text: string) => clip(redactSecrets(text).text.replace(/\s+/g, " ").trim(), QUICK_REPLY.answerChars)

export type QuickReplyInput = {
  now(): number
  enabled(): boolean
  events: {
    /** The newest `limit` events of a session. */
    tail(sessionId: SessionId, limit: number): readonly Event[]
    after(sessionId: SessionId, seq: number, limit: number): readonly Event[]
  }
  /** The chat's name: what a turn is about when its request is older than the events read. */
  title(sessionId: SessionId): string | undefined
  /** Whether a queued message joins the running turn after its current step (else it waits for the whole answer). */
  afterStep(sessionId: SessionId): boolean
  queued(sessionId: SessionId, queueId: QueueId): boolean
  told(sessionId: SessionId): ReadonlyArray<{ message: string; answer: string }>
  /** `lastModelAt`: when the agent's model last wrote something. */
  ask(input: { sessionId: SessionId; question: string; signal: AbortSignal; attachments: Added["attachments"]; lastModelAt: number | undefined }): Promise<string | undefined>
  /**
   * `note`: everything the answer was given to and the queue ids of those messages, for the agent's note; `message` only names the message
   * it stands under. Absent when one of them came with options for its own turn: the running agent, with other tools, must not read it.
   */
  publish(reply: { sessionId: SessionId; queueId: QueueId; message: string; sentAt: number; text: string }, note: { message: string; queueIds: readonly string[] } | undefined): void
  wait?: { first: number; second: number }
}

type Added = Extract<Event, { type: "queue.added" }>

export function createQuickReplies(input: QuickReplyInput) {
  const wait = input.wait ?? { first: QUICK_REPLY.waitMs, second: QUICK_REPLY.secondWaitMs }
  type Pending = { event: Added; messages: Added[]; timer: ReturnType<typeof setTimeout> }
  const pending = new Map<SessionId, Pending>()
  const calls = new Set<AbortController>()
  let stopped = false
  const state = (event: Added) => messageState(input.events.after(event.sessionId, event.seq, QUICK_REPLY.tailEvents), event)

  function later(sessionId: SessionId, entry: Omit<Pending, "timer">, ms: number, second: boolean) {
    const timer = setTimeout(() => { pending.delete(sessionId); void settle(sessionId, entry, second) }, ms)
    timer.unref?.()
    pending.set(sessionId, { ...entry, timer })
  }

  async function settle(sessionId: SessionId, pendingEntry: Omit<Pending, "timer">, second: boolean) {
    const call = new AbortController()
    try {
      if (stopped || !input.enabled()) return
      // The ones taken back or rewritten drop out; the answer stands under the last one left.
      const left = pendingEntry.messages.filter((message) => state(message) !== "settled")
      const event = left.at(-1)
      if (!event) return
      const entry = { event, messages: left }
      const now = state(event)
      if (now === "read" && !second) return later(sessionId, entry, wait.second, true)
      calls.add(call)
      // A removed attachment looks like a delivery in the event log. Check the live queue before reading its bytes.
      const messages = entry.messages.filter(message => !message.attachments.some(ref => ref.mime.startsWith("image/")) || input.queued(sessionId, message.queueId))
      if (!messages.includes(entry.event)) return
      const attachments = messages.flatMap(message => message.attachments.filter(ref => ref.mime.startsWith("image/")))
      const events = input.events.tail(sessionId, QUICK_REPLY.tailEvents)
      const ownTurn = messages.some((message) => message.turnOptions !== undefined)
      const question = quickReplyPrompt({ events, told: input.told(sessionId), messages: messages.map(message => message.displayText ?? message.text), title: input.title(sessionId), afterStep: !ownTurn && input.afterStep(sessionId), read: now === "read", now: input.now() })
      const text = quickReplyText((await input.ask({ sessionId, question, attachments, lastModelAt: lastModelAt(events), signal: AbortSignal.any([call.signal, AbortSignal.timeout(QUICK_REPLY.timeoutMs)]) })) ?? "")
      // The agent was faster: its own words are the answer.
      if (!text || stopped || state(entry.event) === "settled") return
      // One of the others was taken back or rewritten meanwhile: this answer holds its words, so what is left is asked again.
      const still = messages.filter((message) => state(message) !== "settled")
      if (still.length < messages.length) return await settle(sessionId, { event, messages: still }, second)
      const shown = entry.event.displayText ?? entry.event.text
      input.publish({ sessionId, queueId: entry.event.queueId, message: shown.slice(0, 200), sentAt: entry.event.at, text }, ownTurn ? undefined : { message: messages.map((message) => message.displayText ?? message.text).join("\n\n"), queueIds: messages.map((message) => message.queueId) })
    } catch {
      // No answer, no network, over budget, a deleted session: the message waits for the agent as it always did.
    } finally { calls.delete(call) }
  }

  return {
    /** A message the user typed into a chat whose turn runs. Several in a row get one answer, under the last one. */
    added(event: Added) {
      if (stopped) return
      const before = pending.get(event.sessionId)
      if (before) clearTimeout(before.timer)
      later(event.sessionId, { event, messages: [...(before?.messages ?? []), event].slice(-5) }, wait.first, false)
    },
    stop() {
      stopped = true
      for (const entry of pending.values()) clearTimeout(entry.timer)
      pending.clear()
      for (const call of calls) call.abort()
    },
  }
}
