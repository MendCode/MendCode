import { pacer } from "./pacer"
import { MAX_FRAME_BYTES, type ForegroundState, type SessionDetail, type SessionId, type SessionInspection } from "@mendcode/protocol"
import type { Store } from "@mendcode/store"
import { readEventsWindow } from "./events-window"
import { readSessionHistory } from "./session-reader"
import { lifecycleOf } from "./session-lifecycle"
import { redactValue } from "./secrets"

function fileDiff(file: ReturnType<Store["turns"]["files"]["list"]>[number]) {
  const entry = { path: file.path, before: file.before.state, ...(file.after ? { after: file.after.state } : {}) }
  if (!file.after || file.before.state === "skipped" || file.after.state === "skipped") return entry
  try {
    const decode = (state: typeof file.before) => state.state === "content" ? new TextDecoder("utf-8", { fatal: true }).decode(state.content) : ""
    const before = decode(file.before)
    const after = decode(file.after)
    if (before === after) return entry
    const lines = (text: string) => text ? text.replace(/\n$/, "").split("\n") : []
    const old = lines(before)
    const next = lines(after)
    const patch = [`--- ${file.before.state === "absent" ? "/dev/null" : `a/${file.path}`}`, `+++ ${file.after.state === "absent" ? "/dev/null" : `b/${file.path}`}`, `@@ -${old.length ? 1 : 0},${old.length} +${next.length ? 1 : 0},${next.length} @@`, ...old.map((line) => `-${line}`), ...next.map((line) => `+${line}`)].join("\n")
    return { ...entry, patch: patch.slice(0, 6_000), ...(patch.length > 6_000 ? { truncated: true } : {}) }
  } catch { return entry }
}

/** Defensive redaction for metadata and older events which predate secret capture. */
export function sanitizeSession<T>(value: T): T {
  return redactValue(value, { keys: /^(?:api[_-]?key|authorization|password|credential|secret|access[_-]?token|refresh[_-]?token|private[_-]?key|cookie)$/i, memo: true })
}

/** Most sub-agents one list carries with its chats. */
const MAX_FAMILY_ROWS = 60

/** Whether the session's unfinished goal goes on by itself or waits for the user; undefined without one. */
export function goalPlace(store: Store, id: SessionId): "working" | "waiting" | undefined {
  const goal = store.goals.current(id)?.goal
  return !goal || goal.status === "complete" ? undefined : goal.status === "active" && goal.stalled === undefined ? "working" : "waiting"
}

type ListQuery = { ids?: readonly SessionId[] | undefined; limit?: number | undefined; directory?: string | undefined; project?: string | undefined; roots?: boolean | undefined; since?: number | undefined; search?: string | undefined; find?: string | undefined; typed?: boolean | undefined; agent?: string | undefined; model?: string | undefined; state?: string | undefined; active?: boolean | undefined; archived?: boolean | undefined; hideEmpty?: boolean | undefined; place?: "list" | "later" | "tucked" | undefined; offset?: number | undefined; families?: boolean | undefined }

export function createSessionAutomation(input: {
  store: Store
  foreground(id: SessionId): ForegroundState | undefined
  /** True when the session's queue is held (a cancel, an interrupt or a restart): nothing of it starts until the user releases it. */
  held?(id: SessionId): boolean
  loops(): SessionInspection["loops"]
  tasks(id: SessionId): SessionInspection["subagents"]
  /** What the listing carries about where the chat stands (session-places.ts). */
  place?(id: SessionId): { later?: { until: number | null }; backAt?: number }
}) {
  const { store } = input
  function detail(id: SessionId): SessionDetail | undefined {
    const row = store.sessionSummary(id)
    if (!row) return undefined
    const summary = { ...row, ...input.place?.(id), lifecycle: lifecycleOf(store, id) }
    const last = store.lastTurnStatus(id)
    const state = input.foreground(id) ?? (summary.queued ? "queued" : "idle")
    const pending = store.pendingRequestsOf(id)
    const status = pending.some((event) => event.kind === "question") ? "waiting_for_input"
      : pending.length ? "waiting_for_approval"
      // No turn and a queue that waits for the user: it is not running, and whoever watches it must not wait for it to go on.
      : state === "queued" && summary.queued && input.held?.(id) ? "held"
      : summary.queued || !["idle", "error"].includes(state) ? "running"
      : state === "error" || last === "failed" ? "failed"
      // A deliberate cancel and a turn the daemon lost (restart, transport) are different facts: a script retries only the second.
      : last === "cancelled" ? "cancelled"
      : last === "interrupted" ? "interrupted"
      : last === "completed" ? "completed" : "idle"
    const agent = store.sessionAgent(id)
    const model = store.sessionModel(id)
    const goal = goalPlace(store, id)
    // The tags and color the user gave the session (its agent-view metadata), for the picker.
    const marks = store.agentCommands.getMetadata(id)
    return sanitizeSession({ ...summary, ...(store.meta.get(`session.summary:${id}`) ? { summary: store.meta.get(`session.summary:${id}`) } : {}), ...(store.meta.get(`session.title.manual:${id}`) === "true" ? { named: true } : {}), ...(marks?.tags.length ? { tags: marks.tags } : {}), ...(marks?.color ? { color: marks.color } : {}), ...(goal ? { goal } : {}), state, status, permission: store.permissionModeOf(id), ...(agent ? { agent } : {}), ...(model ? { model } : {}), ...(store.detached.has(id) ? { detached: true } : {}) })
  }

  /** The questions of a list for the store; a chat in Later is known to `around` alone. */
  function placedOf({ place, offset: _offset, ...filters }: ListQuery) {
    return { ...filters, directory: filters.project ?? filters.directory, ...(place ? { archived: false, onlyArchived: place === "tucked" } : {}) }
  }

  /** Every match of a search in its place by what a list shows of a chat, the closest titles first. What a session does now (`state`, `active`) is not asked here. */
  function rank(options: ListQuery, away: readonly SessionId[]): SessionId[] {
    // The place is part of the question: a match elsewhere never decides what counts as one here.
    return store.findSessions({ ...placedOf(options), ...(options.place === "later" ? { ids: away } : options.place === "list" ? { except: away } : {}) }, true)
  }

  type Around = { /** The chats in Later, in their order. */ away: readonly SessionId[]; /** The sub-agents worth a row. */ children(): readonly SessionId[] }
  const NOTHING: Around = { away: [], children: () => [] }

  /** The `state` and `active` filters of a list, on a chat's row. */
  function passes(session: SessionDetail, options: ListQuery) {
    const active = session.queued > 0 || !["idle", "error"].includes(session.state)
    const state = options.state === "busy" ? active : options.state === "waiting" ? session.status.startsWith("waiting_") : options.state === undefined || options.state === session.state || options.state === session.status
    return state && (options.active === undefined || options.active === active)
  }

  /** Whether the chat still passes what the store alone decides: a rename, a model change or an archive can take it out. */
  function stored(options: ListQuery, id: SessionId) {
    const query = { ...placedOf(options), ids: [id] }
    return (options.find?.trim() ? store.findSessions(query) : store.sessionIds(query)).length > 0
  }

  /** A paced list's rows as they are now, for the chats `touched` while it was put together: one that no longer belongs in it goes. */
  function reread(listed: SessionDetail[], options: ListQuery, touched: ReadonlySet<SessionId>): SessionDetail[] {
    return listed.flatMap((summary) => {
      if (!store.hasSession(summary.sessionId)) return []
      if (!touched.has(summary.sessionId)) return [summary]
      const now = detail(summary.sessionId)
      if (!now) return []
      // A sub-agent listed under its parent (`families`) never had to pass the filters, so only a row that did can stop passing them.
      const kin = !!options.families && summary.parentId !== undefined
      const gone = kin ? options.place === "tucked" ? now.archivedAt === undefined : now.archivedAt !== undefined && !options.archived : !stored(options, summary.sessionId)
      return gone || options.place === "list" && now.later || options.place === "later" && !now.later || passes(summary, options) && !passes(now, options) ? [] : [now]
    })
  }

  /** The list, one chat looked at per step: a caller with others waiting stops between steps (`listPaced`). */
  function* steps(options: ListQuery, around: Around): Generator<void, SessionDetail[]> {
    const sessions: SessionDetail[] = []
    const limit = options.limit ?? 100
    const away = new Set(options.place === "list" ? around.away : [])
    const { place } = options
    // A list in an order of its own: the chats set aside, or a search, ranked once for all its pages.
    const placed = placedOf(options)
    let order = options.ids ? place === "later" ? options.ids.filter((id) => around.away.includes(id)) : options.ids
      : place === "later" ? around.away : options.find?.trim() ? store.findSessions(placed) : undefined
    // What the store alone decides starts at the page asked for: a long list read page after page reads each row once.
    const direct = !order && options.state === undefined && options.active === undefined
    const from = direct ? options.offset ?? 0 : 0
    let skip = direct ? 0 : options.offset ?? 0
    const page = (offset: number) => {
      if (!order) return store.listSessions({ ...placed, except: [...away], limit: 500, offset })
      const ids = order.slice(offset, offset + 500)
      const found = new Map(store.listSessions({ ...(options.ids || place === "later" ? placed : { archived: true, roots: false }), ids, limit: 500 }).map((row) => [row.sessionId, row]))
      return ids.flatMap((id) => found.get(id) ?? [])
    }
    // Bytes of `JSON.stringify(sessions)`, kept as entries are added: "[", "]" and a comma before every entry after the first.
    let bytes = 2
    /** The sub-agents of the chats listed, after them: one under a parent that is not listed has nowhere to stand. */
    const withFamilies = () => {
      if (!options.families) return sessions
      const listed = new Set(sessions.map((session) => session.sessionId))
      let rows = 0
      for (const id of new Set(around.children())) {
        if (rows === MAX_FAMILY_ROWS) break
        const parent = store.sessionInfo(id)?.parentId
        if (!parent || !listed.has(parent as SessionId)) continue
        const session = detail(id)
        if (!session) continue
        const size = Buffer.byteLength(JSON.stringify(session)) + 1
        if (bytes + size > MAX_FRAME_BYTES - 16_000) break
        bytes += size
        rows++
        sessions.push(session)
        listed.add(id)
      }
      return sessions
    }
    // A chat used between two steps moves up the order: a later page can carry it again.
    const looked = new Set<SessionId>()
    for (let offset = from; sessions.length < limit; offset += 500) {
      yield
      const candidates = page(offset)
      // More pages will be read after other work ran, which can move a chat across them: the order is taken now.
      // A list the first page already fills never reads them all.
      if (!order && candidates.length === 500 && !(direct && limit <= 500)) order = store.sessionIds({ ...placed, except: [...away] })
      for (const candidate of candidates) {
        if (away.has(candidate.sessionId) || looked.has(candidate.sessionId)) continue
        looked.add(candidate.sessionId)
        yield
        if (skip > 0 && options.state === undefined && options.active === undefined) { skip--; continue }
        // `waiting`: an approval or a question still open. Checked before the full detail, so a scan of every session stays cheap.
        if (options.state === "waiting" && !store.pendingRequestsOf(candidate.sessionId).length) continue
        // What works or has a queue is known without the detail, which reads several tables per session: asked on every bot turn, over every session there is.
        if (options.active === true && !candidate.queued && ["idle", "error"].includes(input.foreground(candidate.sessionId) ?? "idle")) continue
        const session = detail(candidate.sessionId)
        if (!session) continue
        if (!passes(session, options)) continue
        // A page starts after the ones that pass every filter.
        if (skip > 0) { skip--; continue }
        const size = Buffer.byteLength(JSON.stringify(session)) + (sessions.length ? 1 : 0)
        if (bytes + size > MAX_FRAME_BYTES - 16_000) return withFamilies()
        bytes += size
        sessions.push(session)
        if (sessions.length === limit) break
      }
      if (order ? offset + 500 >= order.length : candidates.length < 500) break
    }
    return withFamilies()
  }

  function list(options: ListQuery, around = NOTHING): SessionDetail[] {
    const run = steps(options, around)
    for (;;) {
      const step = run.next()
      if (step.done) return step.value
    }
  }

  /** `list` for a reader on the wire: it lets everyone else through every few milliseconds, so a long list freezes nobody. */
  async function listPaced(options: ListQuery, around = NOTHING, rest: () => Promise<void> | undefined = pacer()): Promise<SessionDetail[]> {
    const run = steps(options, around)
    for (;;) {
      const step = run.next()
      if (step.done) return step.value
      const wait = rest()
      if (wait) await wait
    }
  }

  function inspect(id: SessionId, limit = 50): SessionInspection | undefined {
    const session = detail(id)
    if (!session) return undefined
    const messages = readSessionHistory(store, { sessionId: id, limit: limit || 50 })
    const window = readEventsWindow({ store, sessionId: id, limit: 500 })
    const pending = store.pendingRequestsOf(id)
    const result: SessionInspection = {
      session, state: session.status, messages: messages.ok ? messages.result : { turns: [] },
      children: store.sessionChildren(id).slice(0, 100).map((child) => detail(child)!),
      subagents: input.tasks(id), loops: input.loops().filter((loop) => loop.sessionId === id).slice(0, 100),
      pending: { questions: pending.filter((event) => event.kind === "question"), permissions: pending.filter((event) => event.kind === "approval" && event.tool !== "plan_review"), planReviews: pending.filter((event) => event.tool === "plan_review") },
      events: window.events,
      diff: store.turns.list(id).filter((turn) => !turn.reverted).flatMap((turn) => store.turns.files.list(id, turn.turnId).map(fileDiff)).slice(-500),
      truncated: window.more || !!(messages.ok && messages.result.older),
    }
    if (limit === 0 && messages.ok) {
      while (result.messages.older !== undefined) {
        const older = readSessionHistory(store, { sessionId: id, before: result.messages.older, limit: 50 })
        if (!older.ok || !older.result.turns.length) break
        const next = { ...result.messages, turns: [...older.result.turns, ...result.messages.turns], older: older.result.older }
        if (Buffer.byteLength(JSON.stringify({ ...result, messages: next })) > MAX_FRAME_BYTES - 16_000) break
        result.messages = next
      }
      result.truncated = window.more || result.messages.older !== undefined
    }
    const safe = sanitizeSession(result)
    const collections = [safe.events, safe.messages.turns, safe.children, safe.subagents, safe.loops, safe.diff, safe.pending.questions, safe.pending.permissions, safe.pending.planReviews]
    // Each entry is measured once: measuring the whole answer again per entry dropped froze the daemon on a long chat.
    const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? "null")
    let total = bytesOf(safe)
    if (total > MAX_FRAME_BYTES - 8_000) {
      if (!safe.truncated) total-- // "true" is a byte shorter than "false".
      safe.truncated = true
      const parts = collections.map((entries) => {
        const sizes = (entries as unknown[]).map(bytesOf)
        return { entries, sizes, gone: 0, bytes: sizes.reduce((sum, size) => sum + size + 1, 1) }
      })
      while (total > MAX_FRAME_BYTES - 8_000) {
        const left = parts.filter((part) => part.gone < part.sizes.length)
        if (!left.length) break
        const largest = left.reduce((most, part) => part.bytes > most.bytes ? part : most)
        const last = largest.gone === largest.sizes.length - 1
        const size = largest.sizes[largest.gone++]! + (last ? 0 : 1)
        largest.bytes -= size
        total -= size
      }
      for (const part of parts) if (part.gone) part.entries.splice(0, part.gone)
    }
    return safe
  }
  return { detail, list, listPaced, reread, rank, inspect }
}
