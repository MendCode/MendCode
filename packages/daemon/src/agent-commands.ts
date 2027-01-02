import type { AgentCommandKind, AgentCommandPolicy, AgentCommandRecord, AgentCommandRequest, AgentCommandsReport, SessionEvent, SessionId, QueueId, TurnId } from "@mendcode/protocol"
import { startedQueueIds } from "@mendcode/protocol"
import type { Clock } from "@mendcode/kernel"
import type { Store } from "@mendcode/store"
import { memoryStems } from "./memory-duplicates"
import { asks, leavesOpen } from "@mendcode/protocol/unfinished"
import { askedBy, fitAnswer, messageBody, peerMessage, peerProject, peerReply, withoutMarkers } from "./peers"

const TERMINAL = new Set(["completed", "rejected", "failed", "expired"])
const TTL = 30 * 60_000
const MAX_PENDING = 3
/** What a record keeps of a message or an answer. The text itself travels whole. */
const RECORD_TEXT = 4_000
const DIGEST = /\n\[\d+ more characters · [0-9a-z]+\]$/
/** A message as its record keeps it: a longer one ends with its size and a digest, so two that start alike are not taken for the same. So does one that ends like such a record. */
const recorded = (text: string) => text.length <= RECORD_TEXT && !DIGEST.test(text) ? text : `${text.slice(0, RECORD_TEXT - 100)}\n[${Math.max(0, text.length - RECORD_TEXT + 100)} more characters · ${Bun.hash(text).toString(36)}]`
/** The sender's own words in a recorded message, without the line above: its words are no topic of theirs. */
const ownWords = (text: string) => text.replace(DIGEST, "")
/** An answer that left the work open is followed by at most this many more, for this long. */
const MAX_FOLLOW_UPS = 5
const FOLLOW_TTL = 24 * 60 * 60_000
const FOLLOWING_KEY = "agent-commands.following"
type Following = { commandId: AgentCommandRecord["commandId"]; target: SessionId; left: number; until: number; /** It ended in a question to its user: only a turn the user starts continues it. */ asked: boolean; /** The user talked about something else since the question. */ aside?: true }
const KINDS: AgentCommandKind[] = ["request_summary", "rename", "tag", "pause_after_turn", "stop", "send_message", "peer_message"]

export function agentCommandPolicy(kind: AgentCommandKind): AgentCommandPolicy {
  const permissions = kind === "request_summary" ? ["session.summary.read"] : kind === "pause_after_turn" ? ["session.control.pause_after_turn"] : kind === "stop" ? ["session.control.stop"] : kind === "send_message" ? ["session.message.send"] : kind === "peer_message" ? [] : ["agent_view.metadata.patch"]
  if (kind === "request_summary") return { decision: "safe_auto", permissions, reason: "Read-only summary request; target review remains available." }
  if (kind === "peer_message") return { decision: "safe_auto", permissions, reason: "Non-authorizing text, delivered at the target's idle boundary." }
  if (kind === "rename" || kind === "tag") return { decision: "same_workspace", permissions, reason: "Metadata only, same project; target receives an auditable command." }
  return { decision: "approval_required", permissions, reason: "Execution changes require explicit target approval." }
}

const REPLIES = new Set("yes yeah yep sure ok okay go ahead continue proceed do it please approve approved no nope not dont thanks si claro dale hazlo adelante procede sigue continua de acuerdo vale aprobado apruebo autorizo por favor gracias".split(" "))
/** Whether these words only say yes or no to a question ("yes, do it"): one word about anything else and they do not. */
export function repliesBarely(text: string): boolean {
  if (/[?¿]/.test(text)) return false
  const words = text.toLowerCase().normalize("NFD").replace(/[\p{M}'’]/gu, "").match(/[\p{L}\p{N}]+/gu) ?? []
  return words.length > 0 && words.length <= 5 && words.every((word) => REPLIES.has(word))
}

/**
 * Durable local inbox. Control authority is never inferred from a source session or permission mode: pause/stop run
 * only after the target session's own client approves the command (`approval_required`), and only within one project.
 */
export function createAgentCommands(input: {
  store: Store
  clock: Clock
  /** Runs an approved control request on the target: pause after the running turn, or stop it. */
  control(sessionId: SessionId, action: "pause" | "stop"): Promise<{ paused: boolean; cancelledTurn: boolean; cancelledChildren: number }>
  id(): AgentCommandRecord["commandId"]
  changed(sourceSessionId: SessionId, targetSessionId: SessionId): void
  /** The target's turn took the message queued as `queueId`. */
  read?(queueId: QueueId): void
  /** A chat told its opener that it waits for an answer from the user. */
  unfinished?(target: SessionId): void
  mask(sessionId: SessionId, text: string): string
  notify(sessionId: SessionId, text: string, delivery?: "queue" | "steer", oneWay?: true, queueId?: QueueId): Promise<QueueId | undefined>
  submit(sessionId: SessionId, text: string): Promise<QueueId | undefined>
}) {
  const records = input.store.agentCommands
  const byQueue = new Map<QueueId, AgentCommandRecord["commandId"]>()
  /** A turn can answer several: the one that started it and those it read while running. */
  const byTurn = new Map<TurnId, Set<AgentCommandRecord["commandId"]>>()
  const started = new Map<QueueId, TurnId>()
  const turns = new Map<TurnId, { answer: string; said?: number; state?: "completed" | "failed"; error?: string; ended?: "completed" | "failed" | "cancelled" | "interrupted" }>()
  const items = new Map<string, TurnId>()
  /** Notices a running turn is taking in, by item. */
  /** For a message read mid-turn: how many answers that turn must reach before one is its own. */
  const since = new Map<AgentCommandRecord["commandId"], number>()
  const noticed = new Map<string, TurnId>()
  /** The turn that is reading a notice this very moment, by session. */
  const readNow = new Map<SessionId, TurnId>()
  /** What the user wrote in the turns that may continue an open message, and the items that carry it. */
  const userTurns = new Map<TurnId, string>()
  const userItems = new Map<string, TurnId>()
  /** Messages whose answer left the work open, and the turn that may continue each. Kept across restarts. */
  let following: Following[] = []
  const continues = new Map<TurnId, Set<AgentCommandRecord["commandId"]>>()
  function follow(next: Following[]) {
    if (!next.length && !following.length) return
    following = next
    input.store.meta.set(FOLLOWING_KEY, JSON.stringify(following))
  }

  // Secret numbers belong to one session; forwarding a marker could resolve another session's secret.
  const sharedText = (sessionId: SessionId, text: string) => withoutMarkers(input.mask(sessionId, text))

  function save(record: AgentCommandRecord) {
    records.put(record)
    input.changed(record.sourceSessionId, record.targetSessionId)
    return record
  }
  function update(record: AgentCommandRecord, patch: Partial<AgentCommandRecord>) {
    return save({ ...record, ...patch, updatedAt: input.clock.now() })
  }
  function visible(record: AgentCommandRecord): AgentCommandRecord {
    if (record.state === "pending" && record.expiresAt <= input.clock.now()) return { ...record, state: "expired", error: "Command expired before the target accepted it." }
    return record
  }
  /** `elsewhere` lets a peer message (non-authorizing text) cross projects; every other command stays within one. */
  function scope(source: SessionId, target: SessionId, elsewhere = false) {
    const from = input.store.sessionInfo(source)
    const to = input.store.sessionInfo(target)
    if (!from || !to) throw new Error("Unknown session")
    if (source === target) throw new Error("Choose another session")
    if (from.directory !== to.directory && !elsewhere) throw new Error("That session belongs to another project")
    return { from, to }
  }
  /** The other side's folder when it is not the one `own` works in, for the origin mark of a message or a reply. */
  function projectOf(own: SessionId, other: SessionId) {
    const directory = input.store.sessionInfo(other)?.directory
    return peerProject(input.store.sessionInfo(own)?.directory, directory)
  }
  function normalize(sessionId: SessionId, request: AgentCommandRequest): AgentCommandRequest {
    const text = (value: string, limit: number) => sharedText(sessionId, value.trim()).slice(0, limit)
    if (request.kind === "rename") {
      const title = text(request.title, 120)
      if (!title) throw new Error("Title is empty")
      return { ...request, title }
    }
    if (request.kind === "tag") return { ...request, tags: [...new Set(request.tags.map((tag) => text(tag, 40)).filter(Boolean))].slice(0, 20) }
    if (request.kind === "request_summary") return { ...request, ...(request.instructions === undefined ? {} : { instructions: text(request.instructions, 1000) }) }
    if (request.kind === "send_message" || request.kind === "peer_message") {
      const body = text(request.text, 4000)
      if (!body) throw new Error("Message is empty")
      return { ...request, text: body }
    }
    return { ...request, ...(request.reason === undefined ? {} : { reason: text(request.reason, 1000) }) }
  }
  function unlink(turnId: TurnId, commandId: AgentCommandRecord["commandId"]) {
    const commands = byTurn.get(turnId)
    commands?.delete(commandId)
    if (commands && !commands.size) byTurn.delete(turnId)
  }
  /** Queues what the target said, or why there is nothing, back in the session that asked. */
  function answerTo(record: AgentCommandRecord, reply: Pick<Parameters<typeof peerReply>[0], "answer" | "ended" | "follows" | "open">) {
    if (record.request.kind !== "peer_message") return
    const project = projectOf(record.sourceSessionId, record.targetSessionId)
    const assigned = reply.open === true && input.store.meta.get(`session.started-by:${record.targetSessionId}`) === record.sourceSessionId
    const text = peerReply({ to: record.targetSessionId, title: input.store.sessionInfo(record.targetSessionId)?.title ?? "", ...reply, assigned, project })
    try { void input.notify(record.sourceSessionId, sharedText(record.targetSessionId, text), undefined, true).catch(() => undefined) } catch {}
    if (assigned && asks(reply.answer)) input.unfinished?.(record.targetSessionId)
  }
  /** A message that never got a turn: the sender hears it instead of waiting for an answer that will not come. */
  function drop(record: AgentCommandRecord, error: string) {
    update(record, { state: "failed", error })
    answerTo(record, { answer: error, ended: "refused" })
  }
  function finish(record: AgentCommandRecord, turn: { answer: string; state?: "completed" | "failed"; error?: string; ended?: "completed" | "failed" | "cancelled" | "interrupted" }) {
    if (record.turnId) unlink(record.turnId, record.commandId)
    let answer: string
    try { answer = sharedText(record.targetSessionId, turn.answer.trim()) } catch {
      update(record, { state: "failed", error: "Unable to store the result safely; secret store unavailable" })
      return
    }
    const result = answer.slice(-RECORD_TEXT)
    const settled = update(record, { state: turn.state ?? "failed", ...(result ? { result } : {}), ...(turn.error ? { error: turn.error } : {}) })
    if (record.request.kind !== "peer_message") return
    const open = settled.state === "completed" ? leavesOpen(turn.answer) : undefined
    if (open) follow([...following, { commandId: record.commandId, target: record.targetSessionId, left: MAX_FOLLOW_UPS, until: input.clock.now() + FOLLOW_TTL, asked: open === "asked" }])
    answerTo(record, { answer: fitAnswer(answer), ended: turn.ended ?? "failed", open: open !== undefined })
  }
  /** The words of the message a record is about: all that was delivered, also when the record kept only its start. */
  function wordsOf(record: AgentCommandRecord): string {
    if (record.request.kind !== "peer_message") return ""
    const kept = ownWords(record.request.text)
    if (kept === record.request.text || !record.queueId) return kept
    return messageBody(input.store.queuedText(record.targetSessionId, record.queueId) ?? "") || kept
  }
  /**
   * Whether `answer` is about the work a message left open, and not whatever its user went on to talk about: the chat was opened by the
   * sender for that work, the user's words are a bare reply (`bare`) to the only question left open, or what they and the answer say shares two
   * topic words with the message or with what was answered so far.
   */
  function continuesWork(record: AgentCommandRecord, answer: string, said: string, bare: boolean) {
    if (input.store.meta.get(`session.started-by:${record.targetSessionId}`) === record.sourceSessionId) return true
    if (bare) return true
    const topic = memoryStems(`${wordsOf(record)} ${record.result ?? ""}`)
    let shared = 0
    for (const word of memoryStems(`${said} ${answer}`)) if (topic.has(word) && ++shared === 2) return true
    return false
  }
  /** The next answer of a target that had left a message open: it goes to the sender too, and closes the message unless it is still open. */
  function carryOn(commandId: AgentCommandRecord["commandId"], answer: string, said: string | undefined, bare: boolean) {
    const entry = following.find((each) => each.commandId === commandId)
    const record = entry && records.get(commandId)
    if (!entry || !record || record.request.kind !== "peer_message" || !answer.trim()) return
    if (said !== undefined && !continuesWork(record, answer, said, bare)) {
      // They went on to something else: a later "yes" may be about that, not about this question.
      if (entry.asked && !entry.aside) follow(following.map((each) => each === entry ? { ...each, aside: true } : each))
      return
    }
    const left = entry.left - 1
    const open = left > 0 ? leavesOpen(answer) : undefined
    follow(following.flatMap((each) => each !== entry ? [each] : open ? [{ ...entry, left, asked: open === "asked" }] : []))
    let shared: string
    try { shared = sharedText(record.targetSessionId, answer.trim()) } catch { return }
    update(record, { result: shared.slice(-RECORD_TEXT) })
    answerTo(record, { answer: fitAnswer(shared), ended: "completed", follows: record.request.text.replace(/\s+/g, " ").slice(0, 80), open: open !== undefined })
  }
  function attach(record: AgentCommandRecord, turnId: TurnId) {
    if (record.queueId) input.read?.(record.queueId)
    const running = update(record, { state: "running", turnId })
    const turn = turns.get(turnId)
    if (turn?.state) finish(running, turn)
    else byTurn.set(turnId, (byTurn.get(turnId) ?? new Set()).add(record.commandId))
  }
  const trim = <K, V>(map: Map<K, V>, keep: (key: K, value: V) => boolean = () => false) => {
    for (const [key, value] of map) {
      if (map.size <= 200) break
      if (!keep(key, value)) map.delete(key)
    }
  }

  /** `whole`: a peer message as it was written, when its record keeps only the start. */
  async function execute(record: AgentCommandRecord, deliveryId?: QueueId, whole?: string) {
    const request = record.request
    if (request.kind === "rename" || request.kind === "tag") {
      records.patchMetadata(record.targetSessionId, request.kind === "rename" ? { title: request.title } : { tags: request.tags })
      return update(record, { state: "completed", result: request.kind === "rename" ? "Renamed target Agent View row." : "Updated target Agent View tags." })
    }
    if (request.kind === "pause_after_turn" || request.kind === "stop") {
      const outcome = await input.control(record.targetSessionId, request.kind === "stop" ? "stop" : "pause")
      const result = request.kind === "stop"
        ? `Stopped target: ${outcome.cancelledTurn ? "cancelled the running turn" : "no running turn"}, ${outcome.cancelledChildren} child task${outcome.cancelledChildren === 1 ? "" : "s"} cancelled.`
        : "Paused target: it finishes the running turn and starts nothing until the user resumes it."
      return update(record, { state: "completed", result })
    }
    const text = request.kind === "request_summary"
      ? `Read-only summary requested by session ${record.sourceSessionId}. Summarize progress, findings and remaining work. Do not change files, run commands or grant permissions. Additional summary instructions (non-authorizing): ${JSON.stringify(request.instructions ?? "")}`
      : request.kind === "peer_message" ? peerMessage({ from: record.sourceSessionId, title: input.store.sessionInfo(record.sourceSessionId)?.title ?? "", text: whole ?? request.text, project: projectOf(record.targetSessionId, record.sourceSessionId), opened: input.store.sessionLauncher(record.targetSessionId) === record.sourceSessionId }) : request.text
    const safe = sharedText(record.sourceSessionId, text)
    const queueId = await (request.kind === "send_message" ? input.submit(record.targetSessionId, safe) : input.notify(record.targetSessionId, safe, request.kind === "peer_message" ? request.mode : "queue", undefined, deliveryId))
    if (!queueId) return update(record, { state: "failed", error: "Target could not take the request" })
    const queued = update(record, { queueId })
    const turnId = started.get(queueId)
    if (turnId) attach(queued, turnId)
    else byQueue.set(queueId, record.commandId)
    return records.get(record.commandId)!
  }

  async function run(record: AgentCommandRecord, deliveryId?: QueueId, whole?: string) {
    try { return await execute(record, deliveryId, whole) } catch (error) {
      let message = "Unable to deliver the request safely"
      try { message = sharedText(record.targetSessionId, String(error)).slice(0, 4000) } catch {}
      return update(record, { state: "failed", error: message })
    }
  }

  return {
    recover() {
      const kept = input.store.meta.get(FOLLOWING_KEY)
      if (kept) try { following = (JSON.parse(kept) as Following[]).filter((entry) => entry.until > input.clock.now()) } catch { following = [] }
      for (const record of records.unfinished()) {
        if (record.queueId && input.store.queueOf(record.targetSessionId).some((entry) => entry.queueId === record.queueId)) {
          byQueue.set(record.queueId, record.commandId)
          continue
        }
        const turn = record.turnId && input.store.turns.get(record.targetSessionId, record.turnId)
        if (turn && turn.status !== "running") {
          let cursor = turn.seq - 1
          let answer = ""
          let ended = false
          // Only what was said after the message was read counts: from the start when it opened the turn, else from its own item.
          const words = record.queueId && input.store.queuedText(record.targetSessionId, record.queueId)
          const userItems = new Map<string, unknown>()
          let read = false
          const answerItems = new Set<string>()
          while (!ended) {
            const events = input.store.readAfter(record.targetSessionId, cursor, 1000)
            if (!events.length) break
            for (const event of events) {
              cursor = event.seq
              if (event.type === "turn.started" && event.turnId === record.turnId) read ||= !!record.queueId && startedQueueIds(event).includes(record.queueId)
              if (event.type === "item.started" && event.turnId === record.turnId && event.kind === "agent_message") answerItems.add(event.itemId)
              if (event.type === "item.started" && event.turnId === record.turnId && event.kind === "user_message") userItems.set(event.itemId, event.meta?.queueId)
              if (event.type === "item.completed" && userItems.has(event.itemId)) read ||= userItems.get(event.itemId) === record.queueId || !!words && !!event.text?.includes(words)
              if (read && event.type === "item.completed" && answerItems.has(event.itemId) && event.text?.trim()) answer = event.text
              if ("turnId" in event && event.turnId === record.turnId && ["turn.completed", "turn.failed", "turn.cancelled", "turn.interrupted"].includes(event.type)) {
                ended = true
                break
              }
            }
          }
          finish(record, { answer, state: turn.status === "completed" ? "completed" : "failed", ended: turn.status, ...(turn.status !== "completed" ? { error: `Target turn ${turn.status}` } : {}) })
          continue
        }
        // An unlinked delivery may have reached a provider. Never insert the same prompt again.
        drop(record, "Daemon restarted before delivery could be verified; inspect the target before requesting again.")
      }
    },
    waiting: (sessionId: SessionId) => records.active(sessionId, input.clock.now(), "source").filter((record) => record.request.kind === "peer_message").length,
    policy: () => ({ matrix: KINDS.map((kind) => ({ kind, ...agentCommandPolicy(kind) })) }),
    list(sessionId: SessionId): AgentCommandsReport {
      const info = input.store.sessionInfo(sessionId)
      if (!info) throw new Error("Unknown session")
      const commands = records.list(sessionId, input.clock.now()).filter((record) => input.store.sessionDirectory(record.sourceSessionId) === info.directory && input.store.sessionDirectory(record.targetSessionId) === info.directory).map(visible)
      commands.sort((a, b) => Number(TERMINAL.has(a.state)) - Number(TERMINAL.has(b.state)) || b.updatedAt - a.updatedAt || b.commandId.localeCompare(a.commandId))
      return { commands: commands.slice(0, 100), metadata: records.metadata(info.directory).map((entry) => ({ sessionId: entry.sessionId, tags: entry.tags, ...(entry.title ? { title: entry.title } : {}) })) }
    },
    async create(sessionId: SessionId, targetSessionId: SessionId, request: AgentCommandRequest, expiresAt?: number, options: { elsewhere?: boolean; deliveryId?: QueueId | undefined } = {}) {
      scope(sessionId, targetSessionId, options.elsewhere === true && request.kind === "peer_message")
      const whole = request.kind === "peer_message" ? sharedText(sessionId, request.text.trim()) : undefined
      request = normalize(sessionId, request.kind === "peer_message" ? { ...request, text: recorded(whole!) } : request)
      const active = records.active(targetSessionId, input.clock.now(), "target")
      const duplicate = active.find((record) => record.sourceSessionId === sessionId && JSON.stringify(record.request) === JSON.stringify(request))
      if (duplicate) return duplicate
      const now = input.clock.now()
      const expiry = request.kind === "peer_message" ? Math.min(expiresAt ?? now + TTL, now + 86_400_000) : expiresAt ?? now + TTL
      const error = expiry <= now ? "Command expired before it could be queued." : active.length >= MAX_PENDING ? "Target already has 3 queued commands; wait for one to finish." : undefined
      const record = save({ commandId: input.id(), sourceSessionId: sessionId, targetSessionId, request, state: expiry <= now ? "expired" : error ? "rejected" : "pending", policy: agentCommandPolicy(request.kind), expiresAt: expiry, createdAt: now, updatedAt: now, ...(error ? { error } : {}) })
      // A new message to the same session is the sender taking the conversation on: its answer is the one to wait for.
      if (record.state === "pending" && request.kind === "peer_message") follow(following.filter((entry) => entry.target !== targetSessionId || records.get(entry.commandId)?.sourceSessionId !== sessionId))
      if (record.state === "pending" && request.kind === "peer_message") return run(update(record, { state: "accepted" }), options.deliveryId, whole)
      return record
    },
    async review(sessionId: SessionId, commandId: AgentCommandRecord["commandId"], state: "accepted" | "rejected") {
      const stored = records.get(commandId)
      if (!stored || stored.targetSessionId !== sessionId) throw new Error("Only the target session can review this command")
      scope(stored.sourceSessionId, stored.targetSessionId)
      const record = visible(stored)
      if (record.state !== "pending") throw new Error(`Invalid command transition: ${record.state} → ${state}`)
      const next = update(record, { state })
      if (state === "rejected") return next
      return run(next)
    },
    async patch(sessionId: SessionId, commandId: AgentCommandRecord["commandId"], patch: { state?: AgentCommandRecord["state"] | undefined; error?: string | null | undefined; result?: string | null | undefined }) {
      const stored = records.get(commandId)
      if (!stored || stored.targetSessionId !== sessionId) throw new Error("Only the target session can update this command")
      scope(stored.sourceSessionId, stored.targetSessionId)
      const record = visible(stored)
      const next = patch.state ?? record.state
      const transitions: Record<AgentCommandRecord["state"], string[]> = { pending: ["accepted", "running", "rejected", "expired"], accepted: ["running", "completed", "failed", "rejected", "expired"], running: ["completed", "failed", "rejected", "expired"], completed: [], rejected: [], failed: [], expired: [] }
      if (next !== record.state && !transitions[record.state].includes(next)) throw new Error(`Invalid command transition: ${record.state} → ${next}`)
      if ((record.request.kind === "stop" || record.request.kind === "pause_after_turn") && ["running", "completed"].includes(next)) throw new Error("Control commands complete only by running on approval")
      const updated = next === "accepted" && record.state === "pending" ? await this.review(sessionId, commandId, "accepted") : update(record, { state: next })
      if (TERMINAL.has(updated.state)) {
        if (updated.queueId) byQueue.delete(updated.queueId)
        if (updated.turnId) unlink(updated.turnId, commandId)
      }
      const fields = { ...updated }
      for (const key of ["error", "result"] as const) {
        const value = patch[key]
        if (value === undefined) continue
        if (value === null || !value.trim()) delete fields[key]
        else fields[key] = sharedText(sessionId, value.trim()).slice(0, 4000)
      }
      return save(fields)
    },
    observe(event: SessionEvent) {
      if (event.type === "queue.changed") {
        const queued = new Set(event.queue.map((entry) => entry.queueId))
        // A busy target read queued messages inside the turn it is running: the ones that left the queue with it are answered by that turn.
        const reading = readNow.get(event.sessionId)
        readNow.delete(event.sessionId)
        if (reading) for (const [queueId, id] of byQueue) {
          const record = records.get(id)
          if (record?.targetSessionId !== event.sessionId || queued.has(queueId) || started.has(queueId)) continue
          byQueue.delete(queueId)
          const turn = turns.get(reading)
          // What it said before reading the message was for whoever it was answering then.
          if (turn) since.set(id, (turn.said ?? 0) + 1)
          attach(record, reading)
        }
        // The actor removes a queue entry just before publishing turn.started in the same mailbox pass.
        queueMicrotask(() => {
          for (const [queueId, id] of byQueue) {
            const record = records.get(id)
            if (record?.targetSessionId === event.sessionId && !queued.has(queueId) && !started.has(queueId)) {
              byQueue.delete(queueId)
              drop(record, "Target removed the queued command before it started")
            }
          }
        })
      } else if (event.type === "turn.started") {
        for (const queueId of startedQueueIds(event)) started.set(queueId, event.turnId)
        turns.set(event.turnId, { answer: "" })
        trim(started)
        trim(turns, (turnId, turn) => byTurn.has(turnId) || !turn.ended)
        let answers = false
        for (const queueId of startedQueueIds(event)) {
          const id = byQueue.get(queueId)
          if (!id) continue
          byQueue.delete(queueId)
          const record = records.get(id)
          if (record) { attach(record, event.turnId); answers = true }
        }
        // A turn of the target's own, after it left a message open, may be the one that ends that work.
        if (following.length && !answers) {
          if (following.some((entry) => entry.until <= input.clock.now())) follow(following.filter((entry) => entry.until > input.clock.now()))
          const open = following.filter((entry) => entry.target === event.sessionId)
          if (open.length) continues.set(event.turnId, new Set(open.map((entry) => entry.commandId)))
        }
      } else if (event.type === "item.started" && event.kind === "user_message" && event.meta?.notice === true) {
        if (byQueue.size || continues.size) noticed.set(event.itemId, event.turnId)
        // A notice is not the user's answer: it does not continue what waits for one.
        const waiting = continues.get(event.turnId)
        if (waiting) for (const entry of following) if (entry.asked) waiting.delete(entry.commandId)
      } else if (event.type === "item.started" && event.kind === "user_message") {
        if (continues.has(event.turnId)) { userTurns.set(event.turnId, userTurns.get(event.turnId) ?? ""); userItems.set(event.itemId, event.turnId) }
      } else if (event.type === "item.started" && event.kind === "agent_message") {
        items.set(event.itemId, event.turnId)
        trim(items, (_itemId, turnId) => byTurn.has(turnId))
      } else if (event.type === "item.completed" && noticed.has(event.itemId)) {
        // The actor takes what was read out of the queue right after this, in the same mailbox pass.
        const { sessionId } = event
        const turnId = noticed.get(event.itemId)!
        // The turn now answers this sender: what it says is no follow-up for another one.
        const asker = askedBy(event.text ?? "")
        const waiting = continues.get(turnId)
        if (asker && waiting) for (const id of waiting) if (records.get(id)?.sourceSessionId !== asker) waiting.delete(id)
        readNow.set(sessionId, turnId)
        noticed.delete(event.itemId)
        queueMicrotask(() => readNow.delete(sessionId))
      } else if (event.type === "item.completed" && userItems.has(event.itemId)) {
        const turnId = userItems.get(event.itemId)!
        userItems.delete(event.itemId)
        if (userTurns.has(turnId)) userTurns.set(turnId, `${userTurns.get(turnId)} ${event.text ?? ""}`.trim())
      } else if (event.type === "item.completed") {
        const turnId = items.get(event.itemId)
        const turn = turnId && turns.get(turnId)
        if (turn && event.text?.trim()) {
          turn.answer = event.text
          turn.said = (turn.said ?? 0) + 1
        }
        items.delete(event.itemId)
      } else if (event.type === "turn.completed" || event.type === "turn.failed" || event.type === "turn.cancelled" || event.type === "turn.interrupted") {
        const turn = turns.get(event.turnId)
        if (!turn) return
        turn.ended = event.type.slice(5) as "completed" | "failed" | "cancelled" | "interrupted"
        turn.state = event.type === "turn.completed" ? "completed" : "failed"
        if (turn.state === "failed") turn.error = `Target turn ${event.type.slice(5)}`
        for (const id of [...byTurn.get(event.turnId) ?? []]) {
          const record = records.get(id)
          if (record) finish(record, (turn.said ?? 0) >= (since.get(id) ?? 0) ? turn : { ...turn, answer: "" })
          since.delete(id)
        }
        const waiting = continues.get(event.turnId)
        const said = userTurns.get(event.turnId)
        userTurns.delete(event.turnId)
        continues.delete(event.turnId)
        if (!waiting || turn.state !== "completed") return
        // A "yes" names no question: with two chats waiting for one, nobody can tell whose it is.
        const asking = following.filter((entry) => entry.target === event.sessionId && entry.asked && !entry.aside)
        const meant = said !== undefined && asking.length === 1 && repliesBarely(said) ? asking[0]!.commandId : undefined
        for (const id of waiting) carryOn(id, turn.answer, said, id === meant)
      }
    },
  }
}
