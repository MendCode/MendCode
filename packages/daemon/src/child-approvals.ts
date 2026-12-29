import type { SessionEventDraft } from "@mendcode/kernel"
import type { Command, ErrorCode, QueueId, RequestId, SessionEvent, SessionId, TurnId } from "@mendcode/protocol"

/** Waits this long after a child starts waiting before announcing, so children that block together are one notice and one card. */
export const GROUP_DELAY_MS = 1500
/** Items one card lists and singles it opens; the rest are answered in their own session. */
const MAX_LISTED = 12
const SHOWN_DETAIL = 160
/** Replaced cards whose late answer is still applied. */
const MAX_RETIRED = 16
export const APPROVE_ALL = "Allow all"
export const DENY_ALL = "Reject all"
export const ONE_BY_ONE = "One by one"
export const APPROVE_ONE = "Allow once"
export const DENY_ONE = "Reject"

/** A request of a session another session started (`mendcode run --bg`) that waits for the user. */
type Mirror = { header: string; question: string; options: Array<{ label: string; description?: string | undefined }>; context: string; custom: boolean; multiple: boolean }
type Waiting = { child: SessionId; requestId: RequestId; launcher: SessionId; approval: boolean; title: string; tool: string | undefined; detail: string; announced: boolean; mirror: Mirror | undefined; mirrored: boolean; expiry?: ReturnType<typeof setTimeout> | undefined }
type Card = { requestId: RequestId; at: SessionId; launcher: SessionId; items: RequestId[] }
type Single = { requestId: RequestId; at: SessionId; target: RequestId; launcher: SessionId; options: string[]; custom: boolean }

/** The most one question's text and header hold (`QuestionInfo`). */
const MAX_QUESTION = 500
const MAX_HEADER = 30

const firstLine = (text: string) => text.split("\n").find((line) => line.trim())?.replace(/\s+/g, " ").trim() ?? ""
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** A child's question as its own session shows it, or undefined when one card cannot hold it (a batch, a plan). */
function mirrorOf(event: Extract<SessionEvent, { type: "server.request" }>): Mirror | undefined {
  if (event.kind !== "question" || event.planReview) return undefined
  if (event.questions) {
    const asked = event.questions.length === 1 ? event.questions[0]! : undefined
    if (!asked?.options.length) return undefined
    return { header: asked.header, question: asked.question, options: asked.options, context: [asked.context, event.detail].map((part) => part?.trim()).filter((part) => part && part !== asked.question.trim()).join("\n"), custom: asked.custom !== false, multiple: asked.multiple === true }
  }
  if (!event.options?.length) return undefined
  // The plain single form: the title is the header and the detail the question. What does not fit there goes below it, whole.
  const detail = event.detail.trim()
  const fits = detail.length > 0 && detail.length <= MAX_QUESTION && event.title.length <= MAX_HEADER
  return { header: fits ? event.title : "Question", question: fits ? detail : event.title || "Question", options: event.options, context: fits ? "" : detail, custom: true, multiple: event.multiple === true }
}

/**
 * Approvals that sessions started from another session's shell wait for (docs/permissions.md, "Children waiting for approval").
 * Nobody is attached to such a child, so its request used to sit unseen. Here the requests of one launching session are grouped:
 * the launching session's model gets one notice (it cannot approve; it is told to stop polling), and a local terminal of the user
 * gets one card listing what waits with "Approve all", "Deny all" and "One by one". Only the user's own terminal answers a card, and
 * "Approve all" approves exactly the requests the card listed, not ones that arrived after. Nothing runs until a child waits.
 * Core permission rule: every tier.
 */
export function createChildApprovals(deps: {
  /** The session that started `child` from its shell, or undefined. */
  launcherOf(child: SessionId): SessionId | undefined
  /** Sessions a local, interactive terminal of the user has open that can show the card, the launcher's first. */
  humanSessions(launcher: SessionId): SessionId[]
  title(sessionId: SessionId): string
  turnOf(sessionId: SessionId): TurnId | undefined
  requestId(): RequestId
  turnId(): TurnId
  queueId(): QueueId
  emit(event: SessionEventDraft): void
  mask(sessionId: SessionId, text: string): string
  /** The text for the launching session's model; resolves once it is queued or steered (undefined: refused). The `queueId` of a notice still queued rewrites it. */
  notify(launcher: SessionId, text: string, queueId: QueueId): Promise<unknown>
  /** Whether the notice `queueId` still waits in the launcher's queue, unread by its model. */
  queued?(launcher: SessionId, queueId: QueueId): boolean
  /** Takes a notice that still waits back out of the launcher's queue. */
  unqueue?(launcher: SessionId, queueId: QueueId): void
  /** What the user typed for `child`, with its secrets as markers of that session, as an answer given there is; or why it cannot be sent. */
  safeAnswer(child: SessionId, answer: { text: string; answers: string[][] }): { text: string; answers: string[][] } | { ok: false; code: ErrorCode; message: string }
  /** Answers the child's own request as the user. */
  resolveChild(input: { child: SessionId; requestId: RequestId; decision: { kind: "approve"; scope: "once" } | { kind: "deny"; reason?: string } | { kind: "answer"; text: string; answers: string[][] }; clientId: string | undefined }): Promise<void>
  /** Who waits for `launcher`, told to every local terminal so the one with another session open can see it; no children says nothing waits now. */
  announce(waiting: { launcher: SessionId; launcherTitle: string; total: number; children: Array<{ sessionId: SessionId; title: string }> }): void
  /** Minutes a child's approval may wait before it is rejected as timed out; 0 or absent: it waits for the user. Read when each request arrives. */
  timeoutMinutes?(): number
  delayMs?: number
}) {
  const waiting = new Map<RequestId, Waiting>()
  const cards = new Map<SessionId, Card>()
  const singles = new Map<RequestId, Single>()
  const timers = new Map<SessionId, ReturnType<typeof setTimeout>>()
  const delay = deps.delayMs ?? GROUP_DELAY_MS
  const announced = new Map<SessionId, string>()
  /** Each launcher's one notice that may still wait in its queue: rewritten as its requests change, taken back once none waits. */
  const notices = new Map<SessionId, { queueId: QueueId; items: RequestId[]; confirmed: boolean }>()
  /** Cards replaced or answered lately: a terminal that answers one before it saw the replacement still gets its answer applied. */
  const retired = new Map<RequestId, Card>()
  /** Requests a card's answer is being sent to: no new card lists them again. */
  const answering = new Set<RequestId>()
  let stopped = false

  const forLauncher = (launcher: SessionId) => [...waiting.values()].filter((entry) => entry.launcher === launcher)

  function retire(card: Card) {
    retired.set(card.requestId, card)
    if (retired.size > MAX_RETIRED) retired.delete(retired.keys().next().value!)
  }
  /** The launcher's notice while it still waits unread; one its model already read (or that was refused) is forgotten. */
  function queuedNotice(launcher: SessionId) {
    const held = notices.get(launcher)
    if (held?.confirmed && !(deps.queued?.(launcher, held.queueId) ?? false)) notices.delete(launcher)
    return notices.get(launcher)
  }
  function tell(launcher: SessionId, entries: Waiting[], queueId: QueueId) {
    const held = { queueId, items: entries.map((entry) => entry.requestId), confirmed: false }
    notices.set(launcher, held)
    const settle = (accepted: unknown) => {
      if (notices.get(launcher) !== held) return
      if (accepted === undefined) notices.delete(launcher)
      else held.confirmed = true
    }
    void deps.notify(launcher, notice(entries), queueId).then(settle, () => settle(undefined))
  }
  /** One notice per launcher: what is new joins the one still queued, and once nothing it lists waits it leaves the queue. */
  function updateNotice(launcher: SessionId, fresh: Waiting[]) {
    const held = queuedNotice(launcher)
    const kept = held ? held.items.flatMap((id) => waiting.get(id) ?? []) : []
    if (held && !kept.length && !fresh.length) {
      notices.delete(launcher)
      try { deps.unqueue?.(launcher, held.queueId) } catch { /* the session is gone */ }
      return
    }
    if (!fresh.length && (!held || kept.length === held.items.length)) return
    tell(launcher, [...kept, ...fresh], held?.queueId ?? deps.queueId())
  }

  function withdraw(requestId: RequestId, at: SessionId, resolution: "answered" | "abandoned", clientId?: string) {
    try { deps.emit({ type: "server.request.resolved", sessionId: at, requestId, resolution, ...(clientId ? { byClientId: clientId as never } : {}) }) } catch { /* the session is gone */ }
  }
  function closeCard(launcher: SessionId, resolution: "answered" | "abandoned" = "abandoned", clientId?: string) {
    const card = cards.get(launcher)
    if (!card) return
    cards.delete(launcher)
    retire(card)
    withdraw(card.requestId, card.at, resolution, clientId)
  }
  function closeSingles(launcher: SessionId) {
    for (const single of [...singles.values()]) if (single.launcher === launcher) { singles.delete(single.requestId); withdraw(single.requestId, single.at, "abandoned") }
  }

  /** The launcher's approvals as the terminals' notice says them; sent again only when they change. */
  function waitingFor(launcher: SessionId) {
    const approvals = forLauncher(launcher).filter((entry) => entry.approval)
    return { launcher, launcherTitle: clip(deps.mask(launcher, deps.title(launcher)), 60), total: approvals.length, children: approvals.slice(0, MAX_LISTED).map((entry) => ({ sessionId: entry.child, title: clip(deps.mask(entry.child, entry.title) || entry.child, 60) })) }
  }
  function announce(launcher: SessionId) {
    if (stopped) return
    const waitingNow = waitingFor(launcher)
    const key = JSON.stringify(waitingNow.children)
    if ((announced.get(launcher) ?? "[]") === key) return
    if (waitingNow.total) announced.set(launcher, key)
    else announced.delete(launcher)
    try { deps.announce(waitingNow) } catch { /* no terminal to tell */ }
  }

  const line = (entry: Waiting, at: SessionId) => `${clip(deps.mask(at, entry.title), 60)} · ${entry.approval ? (entry.tool ?? "approval") : "question, answer it in that session"}: ${clip(deps.mask(at, entry.detail), SHOWN_DETAIL)}`

  function notice(entries: Waiting[]) {
    const minutes = deps.timeoutMinutes?.() ?? 0
    const expires = minutes > 0 && entries.some((entry) => entry.approval) ? ` An approval nobody answers is rejected after ${minutes} minute${minutes === 1 ? "" : "s"}, and you are told.` : ""
    const lines = entries.map((entry) => `- ${entry.child} ${JSON.stringify(deps.mask(entry.child, entry.title))}: ${entry.approval ? `approval for ${entry.tool ?? "a tool"}` : "a question"}: ${JSON.stringify(clip(deps.mask(entry.child, entry.detail), SHOWN_DETAIL))}`)
    return `Internal notification. ${entries.length === 1 ? "A session you started is" : `${entries.length} sessions you started are`} blocked waiting for the user's approval:\n${lines.join("\n")}\n\nThe user has been shown one card for them in MendCode. You cannot approve, and polling does not help: do not retry the work another way. Tell the user these wait for them, and continue with what does not depend on them.${expires}`
  }

  function groupCard(launcher: SessionId, at: SessionId, entries: Waiting[]): Card {
    const listed = entries.slice(0, MAX_LISTED)
    const more = entries.length - listed.length
    const requestId = deps.requestId()
    const count = listed.length
    const context = [...listed.map((entry) => `• ${line(entry, at)}`), ...(more > 0 ? [`… and ${more} more: answer them in their own sessions`] : []), "", "Allow all allows exactly these, once each."].join("\n")
    deps.emit({
      type: "server.request", sessionId: at, requestId, turnId: deps.turnOf(at) ?? deps.turnId(), kind: "approval", async: true,
      title: `${count} child session${count === 1 ? "" : "s"} waiting for approval`, detail: context.slice(0, 4000),
      options: [{ label: `${APPROVE_ALL} (${count})` }, { label: DENY_ALL }, { label: ONE_BY_ONE }],
    })
    return { requestId, at, launcher, items: listed.map((entry) => entry.requestId) }
  }

  function singleCard(entry: Waiting, at: SessionId) {
    const requestId = deps.requestId()
    const mirror = entry.mirror
    const options = mirror ? mirror.options.map((option) => option.label) : [APPROVE_ONE, DENY_ONE]
    deps.emit({
      type: "server.request", sessionId: at, requestId, turnId: deps.turnOf(at) ?? deps.turnId(), kind: mirror ? "question" : "approval", async: true,
      title: deps.mask(at, `${entry.title || entry.child} ${mirror ? "asks you" : "waits for approval"}`).slice(0, 500),
      ...(mirror ? {
        detail: "",
        questions: [{
          header: deps.mask(at, mirror.header).slice(0, MAX_HEADER) || "Child",
          question: deps.mask(at, mirror.question).slice(0, MAX_QUESTION),
          options: mirror.options.map(({ label, description }) => ({ label, ...(description ? { description: deps.mask(at, description).slice(0, 300) } : {}) })),
          ...(mirror.custom ? {} : { custom: false }),
          ...(mirror.multiple ? { multiple: true } : {}),
          context: deps.mask(at, `Asked in: ${clip(entry.title || entry.child, 60)}${mirror.context ? `\n${mirror.context}` : ""}`).slice(0, 4000),
        }],
      } : {
        detail: deps.mask(at, `${entry.tool ?? "Tool"}: ${clip(entry.detail, 4000)}`).slice(0, 4000),
        options: options.map((label) => ({ label })),
        ...(entry.tool ? { tool: entry.tool } : {}),
      }),
    })
    singles.set(requestId, { requestId, at, target: entry.requestId, launcher: entry.launcher, options, custom: mirror?.custom === true })
  }

  function flush(launcher: SessionId) {
    timers.delete(launcher)
    if (stopped) return
    const entries = forLauncher(launcher)
    const fresh = entries.filter((entry) => !entry.announced)
    for (const entry of fresh) entry.announced = true
    updateNotice(launcher, fresh)
    // A choice a child asks (a settings proposal, a question with options) is shown to the user as it is: a headless child has no one to see it.
    const at = deps.humanSessions(launcher)[0]
    if (at) for (const entry of entries) if (entry.mirror && !entry.mirrored) { entry.mirrored = true; singleCard(entry, at) }
    announce(launcher)
    const approvals = entries.filter((entry) => entry.approval && !answering.has(entry.requestId))
    const open = cards.get(launcher)
    if (!approvals.length) return closeCard(launcher)
    // The same requests are already on the card: leave it where the user is looking at it.
    const listed = approvals.slice(0, MAX_LISTED)
    if (open && open.items.length === listed.length && open.items.every((id, index) => id === listed[index]!.requestId)) return
    closeCard(launcher)
    if (at) cards.set(launcher, groupCard(launcher, at, approvals))
  }

  /** An approval nobody answered in time is rejected as the user would, with the reason; the launcher's model is told so it does not keep waiting. */
  function expire(requestId: RequestId, minutes: number) {
    const entry = waiting.get(requestId)
    if (!entry || stopped) return
    entry.expiry = undefined
    if (answering.has(requestId)) return
    answering.add(requestId)
    const unit = `${minutes} minute${minutes === 1 ? "" : "s"}`
    const reason = `Timed out: nobody answered this approval within ${unit}, so it was rejected. Do not retry the same action; continue with what does not need it.`
    void deps.resolveChild({ child: entry.child, requestId, decision: { kind: "deny", reason }, clientId: undefined }).catch(() => undefined).finally(() => answering.delete(requestId))
    const text = `Internal notification. The approval that session ${entry.child} ${JSON.stringify(deps.mask(entry.child, entry.title))} waited for (${entry.tool ?? "a tool"}: ${JSON.stringify(clip(deps.mask(entry.child, entry.detail), SHOWN_DETAIL))}) timed out after ${unit} and was rejected. That session goes on without it. Tell the user what was left undone; do not retry it another way.`
    void deps.notify(entry.launcher, text, deps.queueId()).catch(() => undefined)
  }
  function arm(entry: Waiting) {
    const minutes = deps.timeoutMinutes?.() ?? 0
    if (!entry.approval || minutes <= 0 || stopped) return
    entry.expiry = setTimeout(() => expire(entry.requestId, minutes), minutes * 60_000)
    entry.expiry.unref?.()
  }
  const disarm = (entry: Waiting) => { if (entry.expiry) clearTimeout(entry.expiry); entry.expiry = undefined }

  function schedule(launcher: SessionId) {
    if (stopped || timers.has(launcher)) return
    const timer = setTimeout(() => flush(launcher), delay)
    timer.unref?.()
    timers.set(launcher, timer)
  }

  /** Answers the requests that still wait, all at once; a request answered meanwhile in its own session is skipped. */
  function answerItems(items: RequestId[], approve: boolean, clientId: string | undefined) {
    for (const requestId of items) {
      const entry = waiting.get(requestId)
      if (!entry || answering.has(requestId)) continue
      answering.add(requestId)
      void deps.resolveChild({ child: entry.child, requestId, decision: approve ? { kind: "approve", scope: "once" } : { kind: "deny" }, clientId }).catch(() => undefined).finally(() => answering.delete(requestId))
    }
  }

  return {
    observe(event: SessionEvent) {
      if (event.type === "server.request") {
        // A command that runs as admin is approved on its own card only, never folded into "Allow all".
        if (event.async || event.tool === "shell_admin") return
        const launcher = deps.launcherOf(event.sessionId)
        if (!launcher || launcher === event.sessionId) return
        const approval = event.kind === "approval" && event.tool !== "plan_review"
        const mirror = mirrorOf(event)
        const held = waiting.get(event.requestId)
        if (held) disarm(held)
        const entry: Waiting = { child: event.sessionId, requestId: event.requestId, launcher, approval, title: deps.title(event.sessionId), tool: "tool" in event ? event.tool : undefined, detail: firstLine(event.detail || event.title || ""), announced: false, mirror, mirrored: false }
        waiting.set(event.requestId, entry)
        arm(entry)
        schedule(launcher)
        return
      }
      if (event.type === "server.request.resolved") {
        const entry = waiting.get(event.requestId)
        if (entry) { disarm(entry); waiting.delete(event.requestId); updateNotice(entry.launcher, []); announce(entry.launcher); schedule(entry.launcher) }
      }
    },
    /** An answer to one of these cards; undefined when the request is not one. Only the user's own terminal answers it. */
    resolve(command: Extract<Command, { type: "request.resolve" }>, human: boolean): { ok: true } | { ok: false; code: ErrorCode; message: string } | undefined {
      // A card replaced while the user answered it is still this module's: its answer goes to what it listed that still waits.
      const card = [...cards.values()].find((entry) => entry.requestId === command.requestId) ?? retired.get(command.requestId)
      const current = card !== undefined && cards.get(card.launcher) === card
      const single = singles.get(command.requestId)
      const at = card?.at ?? single?.at
      if (!at || at !== command.sessionId) return undefined
      const decision = command.decision
      // Dismissing a card answers nothing: the children keep waiting and the card comes back when the group changes.
      if (decision.kind === "deny") {
        if (card) { if (current) { cards.delete(card.launcher); retire(card); withdraw(card.requestId, card.at, "abandoned", command.clientId) } }
        else if (single) { singles.delete(single.requestId); withdraw(single.requestId, single.at, "abandoned", command.clientId) }
        return { ok: true }
      }
      if (!human) return { ok: false, code: "forbidden", message: "[DAEMON]: a child's approval is answered only from a local terminal of the user" }
      if (decision.kind !== "answer") return { ok: false, code: "invalid_command", message: "[DAEMON]: this card takes an answer or a dismissal" }
      const answer = (decision.answers?.[0]?.[0] ?? decision.text).trim()
      if (card) {
        if (current) { cards.delete(card.launcher); retire(card); withdraw(card.requestId, card.at, "answered", command.clientId) }
        if (answer.startsWith(APPROVE_ALL)) void answerItems(card.items, true, command.clientId)
        else if (answer === DENY_ALL) void answerItems(card.items, false, command.clientId)
        else if (answer === ONE_BY_ONE) for (const id of card.items) { const entry = waiting.get(id); if (entry) singleCard(entry, card.at) }
        return { ok: true }
      }
      const target = waiting.get(single!.target)
      const close = () => {
        singles.delete(single!.requestId)
        withdraw(single!.requestId, single!.at, "answered", command.clientId)
      }
      if (!target?.mirror) {
        close()
        if (answer === APPROVE_ONE || answer === DENY_ONE) void answerItems([single!.target], answer === APPROVE_ONE, command.clientId)
        return { ok: true }
      }
      // A choice of several comes as a list; its text is the labels joined, as the child's own session sends it. The card stays until its answer is one the child takes.
      const picked = target.mirror.multiple && decision.answers?.[0]?.length ? [...new Set(decision.answers[0])] : [answer]
      if (!picked.every((each) => each.trim() && (single!.custom || single!.options.includes(each)))) return { ok: false, code: "invalid_command", message: "[DAEMON]: this question takes one of its options" }
      const safe = deps.safeAnswer(target.child, { text: picked.join(", "), answers: [picked] })
      if ("ok" in safe) return safe
      close()
      // Still waiting afterwards: the child refused the answer, so its question is shown again.
      const again = () => {
        if (stopped || waiting.get(target.requestId) !== target) return
        target.mirrored = false
        schedule(target.launcher)
      }
      void deps.resolveChild({ child: target.child, requestId: target.requestId, decision: { kind: "answer", ...safe }, clientId: command.clientId }).then(again, again)
      return { ok: true }
    },
    /** What waits now, for a terminal that connects. */
    snapshot: () => [...announced.keys()].map(waitingFor),
    /** What waits for `launcher` right now. */
    pending: (launcher: SessionId) => forLauncher(launcher).map((entry) => ({ child: entry.child, requestId: entry.requestId, approval: entry.approval })),
    forget(sessionId: SessionId) {
      for (const [id, entry] of waiting) if (entry.child === sessionId || entry.launcher === sessionId) { disarm(entry); waiting.delete(id); if (entry.launcher !== sessionId) schedule(entry.launcher) }
      notices.delete(sessionId)
      closeCard(sessionId)
      closeSingles(sessionId)
      for (const launcher of new Set([...announced.keys(), sessionId])) announce(launcher)
    },
    stop() {
      stopped = true
      for (const entry of waiting.values()) disarm(entry)
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      for (const launcher of [...cards.keys()]) closeCard(launcher)
      for (const single of [...singles.values()]) { singles.delete(single.requestId); withdraw(single.requestId, single.at, "abandoned") }
    },
  }
}
