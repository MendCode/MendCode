import type { SessionId, SessionPlaceItem, SessionPlaceResult, SessionSummary } from "@mendcode/protocol"
import { marksFor, type Line } from "../theme"
import { fit, spread } from "../../view/deck"
import { modalCard, modalLayout, type CardOverlay } from "../../view/modal-card"
import { externalModel, nextChat, nextInList } from "../../view/next-chat"
import { parseSnooze, snoozeChoices, snoozeLabel, type SnoozeChoice } from "../../view/snooze-time"
import { isAway, projectSessions, sidebarStops } from "../../view/sidebar"
import { autoSettled } from "../../view/sidebar-marks"
import { NO_VISITS } from "../../view/visits"
import type { Toast } from "../../view/toast"
import { takeBackKey, takesBack } from "../keymap"
import { botsShown } from "./bots-gate"
import type { AppContext } from "./context"

/**
 * Tucks a chat away, leaves it for later, brings it back and undoes the last of those (docs/sidebar.md "Tuck away and Later"), and the
 * small window that asks until when. The daemon keeps where each chat stands; this sends one command and opens the next chat. Loaded by
 * the first use; closed, it holds no timer and does no work.
 */
export type ChatPlace = ReturnType<typeof createChatPlace>
/** The rows of the list when a key moved one of them: the selection goes to the next row that stays. `stay`: the person is on another page, so no chat opens. */
type From = { stops?: readonly string[]; stay?: boolean }
type Deps = {
  switchSession(id: SessionId): Promise<void>
  /** Opens a chat just made where `/new` opens one; `placed`: it is already in its bot's usual folder and stays there. */
  openNew(id: SessionId, placed: boolean): Promise<void>
}

const CARD_WIDTH = 56
const TYPED_MAX = 60
/** What one `session.place` takes. */
const MOST_ITEMS = 2000
const MOUSE = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/
const UP = new Set(["\x1b[A", "\x1bOA"])
const DOWN = new Set(["\x1b[B", "\x1bOB"])

export function createChatPlace(ctx: AppContext, deps: Deps) {
  const { input, state, say, fail, requestFrame, now } = ctx
  /**
   * What the undo takes back: the chats with the places they had, the chat that was open and the row it was done on. Chats put in the same
   * place while the notice shows are one undo; `toast` is that notice.
   */
  let last: { kind: SessionPlaceItem["place"]; moved: SessionPlaceItem[]; back: SessionId; working: number; waiting: number; row?: string; toast?: Toast; /** The request it answers (`asked`). */ of: number } | undefined
  /** The moves asked for so far: an undo pressed before the answer is for the newest of them, and for no older one if that fails. */
  let asked = 0
  /** The chat the last move opened by itself, where nobody chose to be. */
  let landed: SessionId | undefined
  /** No key was pressed since the notice appeared: the key that undoes is still its own. */
  let fresh = false
  /** `typing`: a time is being written, so a digit is text and not the choice of that number. */
  let asking: { id: SessionId; from: From; typed: string; typing: boolean; selected: number; choices: SnoozeChoice[] } | undefined
  let card: { top: number; left: number; width: number } | undefined
  /** The keys of a held-down or fast hand arrive before the daemon answers the first: one at a time, in order. */
  let line: Promise<unknown> = Promise.resolve()
  let waitingLine = 0
  const going = new Set<string>()
  function inTurn(run: () => Promise<unknown>): Promise<void> {
    waitingLine++
    const done = line.then(run).then(() => undefined).finally(() => { waitingLine-- })
    line = done.catch(() => undefined)
    return done
  }

  const known = () => state.sidebarBots?.sessions() ?? state.sessions
  const find = (id: string): SessionSummary | undefined => state.sidebarBots?.rowSession(id) ?? known().find((session) => session.sessionId === id)
  /** A sub-agent has no place of its own: its chat moves. */
  const chatOf = (id: SessionId) => find(id)?.parentId ?? (id === state.sessionId ? state.sessionParentId : undefined) ?? id

  async function send(items: SessionPlaceItem[], extra: { family?: boolean; reason?: string } = {}): Promise<SessionPlaceResult | undefined> {
    const reply = await input.send({ type: "session.place", items, ...extra })
    if (!reply.ok) return void fail(reply.error.message)
    const result = reply.result as unknown as SessionPlaceResult
    state.sidebarBots?.follow(result.moved.map((item) => item.sessionId))
    return result
  }

  /** Opening a chat gives the keyboard to its prompt; from the list it stays in the list, on the row it was. */
  async function keepingList(open: () => Promise<void>) {
    const [focused, row] = [state.sidebarFocus, state.sidebarSelected]
    await open()
    if (focused) [state.sidebarFocus, state.sidebarSelected] = [true, row]
  }

  /** The rows of the list from top to bottom, as it stands on the screen (or would, while it is hidden). */
  const rowsNow = (): readonly string[] => state.sidebarBots?.live() ? state.sidebarBots.stops() : sidebarStops(projectSessions(autoSettled(state.sessions, state.sessionId), input.directory ?? "", state.sessionId), false)

  /** `rows`: the list as it stood before the chat left it; the chat under it opens. Without its row there, `nextChat` chooses. */
  async function openNext(moved: ReadonlySet<string>, from: SessionId, tucked?: SessionSummary, rows: readonly string[] = []) {
    const beside = tucked && nextInList({ rows, from: tucked.sessionId, gone: moved, find })
    if (beside) return deps.switchSession(beside)
    const seen = state.sidebarSeen
    // A hidden list may not have loaded the bots yet, and only they know where this chat's bot lives.
    if (tucked?.agent && botsShown(state)) state.sidebarBots ??= (await import("./sidebar-bots")).createSidebarBots(ctx)
    const hostOf = tucked && await state.sidebarBots?.hosts()
    if (state.sessionId !== from) return
    const owned = tucked && (hostOf?.(tucked) ?? externalModel(tucked)) !== undefined
    const pick = (sessions: readonly SessionSummary[]) => nextChat({
      sessions, tucked, hostOf, gone: moved, visits: { ...(state.visits ?? NO_VISITS), walk: [] },
      unread: (session) => session.updatedAt > (seen?.get(session.sessionId) ?? Number.POSITIVE_INFINITY),
    })
    let next = pick(known())
    if (!next) {
      // A terminal whose list is hidden may hold none of them: the daemon is asked once before a new chat is made.
      const reply = await input.send({ type: "session.list", place: "list", hideEmpty: true, limit: 100, ...(!owned && input.directory ? { directory: tucked?.directory ?? input.directory } : {}) })
      if (state.sessionId !== from) return
      if (reply.ok) next = pick((reply.result?.sessions as SessionSummary[] | undefined) ?? [])
    }
    if (next) return deps.switchSession(next.sessionId)
    const agent = tucked?.agent
    const home = agent && (state.sidebarBots?.homeOf(agent) ?? state.agentReport?.agents.find((entry) => entry.name === agent)?.bot?.home)
    const create = (reuseEmpty: boolean) => input.send({ type: "session.create", ...(home ? {} : { directory: tucked?.directory ?? input.directory ?? "" }), title: "", ...(agent ? { agent } : {}), ...(tucked?.model && externalModel(tucked) ? { choice: tucked.model } : {}), ...(reuseEmpty ? { reuseEmpty: true } : {}) })
    let reply = await create(true)
    // The blank chat it would reuse may be one that was just put away.
    if (reply.ok && moved.has(String(reply.result?.sessionId))) reply = await create(false)
    if (!reply.ok) return fail(reply.error.message)
    if (state.sessionId === from) await deps.openNew(reply.result?.sessionId as SessionId, !!home)
  }

  /** The selection stands on the next of these chats that is still there, so the key can be pressed again. */
  function select(gone: ReadonlySet<string>, row: string, stops: readonly string[]) {
    const at = stops.indexOf(row)
    state.sidebarSelected = [...stops.slice(at + 1), ...stops.slice(0, Math.max(0, at)).reverse()].find((id) => !gone.has(id) && !going.has(id))
  }

  /** Says what was done and gives that notice the undo. */
  function tell(text: string, held: NonNullable<typeof last>) {
    say(text, "success", { action: { label: "Undo", run: () => void undo() } })
    const toast = ctx.toasts.current
    last = { ...held, ...(toast ? { toast } : {}) }
    fresh = true
    requestFrame()
  }

  type Place = { place: "tucked" } | { place: "later"; until: number | null }
  async function move(target: SessionId, place: Place, options: From & { reason?: string | undefined } = {}) {
    const id = chatOf(target)
    // The same chat asked for twice before the first answer: once is enough.
    if (going.has(id)) return
    const [from, openChat] = [state.sessionId, chatOf(state.sessionId)]
    going.add(id)
    const of = ++asked
    // The selection goes on at once, so the next press is for the next chat: never a header, where the same key hides the project, nor a chat
    // of the other kind, which it would bring back.
    const held = find(target)
    // Read before the chat goes: its own row is what "the next one" is counted from.
    const rows = place.place === "tucked" && !options.stay && id === openChat ? options.stops ?? rowsNow() : undefined
    const stops = options.stops?.filter((row) => { const chat = find(row); return chat !== undefined && isAway(chat) === (held !== undefined && isAway(held)) })
    if (stops) select(new Set([target]), target, stops)
    await inTurn(() => moveNow({ of, id, target, place, from, openChat, ...options, ...(stops ? { stops } : {}), ...(rows ? { rows } : {}) })).finally(() => going.delete(id))
  }

  async function moveNow({ of, id, target, place, from, openChat, stops, rows, stay, reason }: From & { of: number; rows?: readonly string[]; id: SessionId; target: SessionId; place: Place; from: SessionId; openChat: SessionId; reason?: string | undefined }) {
    let source = find(id)
    if (!source && place.place === "tucked" && id === openChat && !stay && state.tuiProfile.sidebarNextChat) {
      const list = await input.send({ type: "session.list", place: "list", limit: 100, ...(input.directory ? { directory: input.directory } : {}) })
      if (list.ok) source = (list.result?.sessions as SessionSummary[] | undefined)?.find(chat => chat.sessionId === id)
    }
    const result = await send([{ sessionId: id, ...place }], { family: true, ...(reason ? { reason: reason.slice(0, 400) } : {}) })
    const failed = !result?.moved.length
    if (failed && stops && state.sidebarFocus) state.sidebarSelected = target
    if (!result) return
    const tucked = place.place === "tucked"
    if (failed) return say(tucked ? "Already tucked away" : "Already in Later", "info")
    const before = last?.kind === place.place && last.toast !== undefined && last.toast === ctx.toasts.current ? last : undefined
    const gone = new Set(result.moved.map((item) => item.sessionId as string))
    // Its family went with it: the row the selection moved on to may be one of them.
    if (stops && state.sidebarSelected && gone.has(state.sidebarSelected)) select(gone, target, stops)
    // Only whoever is still in the chat that went away is taken to the next one.
    const here = state.sessionId
    const leaves = !stay && state.tuiProfile.sidebarNextChat && (here === from ? gone.has(openChat) || gone.has(from) : here === landed && (gone.has(chatOf(here)) || gone.has(here)))
    if (leaves && (!tucked || source)) {
      // The ones asked for after this one are on their way out too.
      await keepingList(() => openNext(new Set([...gone, ...going]), here, tucked ? source : undefined, rows))
      landed = state.sessionId
    }
    const had = new Set(before?.moved.map((item) => item.sessionId))
    const moved = [...before?.moved ?? [], ...result.moved.filter((item) => !had.has(item.sessionId))]
    const [working, waiting] = [(before?.working ?? 0) + result.working, (before?.waiting ?? 0) + result.waiting]
    const others = moved.length - 1
    const parts = [
      tucked ? "Tucked away" : before || place.until === null ? "Left for later" : `Later · ${snoozeLabel(place.until, now())}`,
      ...(before ? [`${moved.length} chats`] : others ? [`with ${others} more`] : []),
      ...(working ? [`${working} still working`] : []),
      // Only a new question brings it back, so one already open is said now.
      ...(waiting ? ["a question is still open"] : []),
    ]
    const row = before ? before.row : stops ? target : undefined
    tell(parts.join(" · "), { kind: place.place, moved, back: before?.back ?? from, of, working, waiting, ...(row ? { row } : {}) })
  }

  /** Puts back what the last one moved, and opens the chat it was done from. */
  const undo = (of?: number) => inTurn(async () => {
    const held = last
    // It was for a move that did not happen, which has already said why.
    if (held && of !== undefined && held.of !== of) return
    if (!held) return of === undefined ? say("Nothing to undo", "info") : undefined
    last = undefined
    state.noticeAction = undefined
    for (let at = 0; at < held.moved.length; at += MOST_ITEMS) {
      if (await send(held.moved.slice(at, at + MOST_ITEMS))) continue
      last = { ...held, moved: held.moved.slice(at) }
      return
    }
    if (state.sessionId !== held.back) await keepingList(() => deps.switchSession(held.back))
    if (held.row && state.sidebarFocus) state.sidebarSelected = held.row
    say(held.moved.length > 1 ? `Back · ${held.moved.length} chats` : "Back where it was", "success")
    requestFrame()
  })

  const bring = (target: SessionId, of = ++asked) => inTurn(async () => {
    const result = await send([{ sessionId: chatOf(target), place: "list" }], { family: true })
    if (!result) return
    if (!result.moved.length) return say("It is in the list", "info")
    tell(result.moved.length > 1 ? `Back in the list · ${result.moved.length} chats` : "Back in the list", { kind: "list", moved: result.moved, back: state.sessionId, of, working: 0, waiting: 0 })
  })

  const tuck = (id: SessionId, options: From & { reason?: string | undefined } = {}) => move(id, { place: "tucked" }, options)
  async function later(id: SessionId, text: string) {
    if (/^(?:off|undo)$/i.test(text.trim())) return bring(id)
    const read = parseSnooze(text, now())
    if (!read) return say("/snooze 2h · tomorrow · monday 9:00 · someday · off", "warning")
    return move(id, { place: "later", until: read.until })
  }

  /** Asks until when; the screen that draws no cards answers with the words instead. */
  function ask(id: SessionId, from: From = {}) {
    if (input.screen.inline || state.page !== "chat") return say("/snooze 2h · tomorrow · monday 9:00 · someday · off", "info")
    asking = { id, from, typed: "", typing: false, selected: 0, choices: snoozeChoices(now()) }
    requestFrame()
  }
  function close() {
    asking = undefined
    card = undefined
    requestFrame()
  }
  const offered = (): SnoozeChoice[] => {
    if (!asking) return []
    if (!asking.typing) return asking.choices
    const read = asking.typed.trim() ? parseSnooze(asking.typed, now()) : undefined
    return read ? [{ label: asking.typed.trim(), until: read.until }] : []
  }
  /** The rows drawn: the times offered, then the one that lets a person write theirs. */
  const rowCount = () => offered().length + (asking?.typing ? 0 : 1)
  async function pick(index: number) {
    const [chosen, held] = [offered()[index], asking]
    if (held && !held.typing && index === held.choices.length) held.typing = true
    if (!chosen || !held) return
    close()
    await move(held.id, { place: "later", until: chosen.until }, held.from)
  }
  function type(text: string) {
    if (!asking) return
    asking.typed = `${asking.typed}${text}`.trimStart().slice(0, TYPED_MAX)
    asking.typing = true
    asking.selected = 0
  }
  /** Every key while the window is open. */
  async function key(pressed: string): Promise<boolean> {
    if (!asking) return false
    const mouse = MOUSE.exec(pressed)
    if (mouse) {
      if (mouse[4] !== "M" || Number(mouse[1]) !== 0 || !card) return true
      const [row, col] = [Number(mouse[3]) - 1 - card.top, Number(mouse[2]) - 1 - card.left]
      if (row >= 0 && row < rowCount() && col >= 0 && col < card.width) await pick(row)
      requestFrame()
      return true
    }
    const count = Math.max(1, rowCount())
    if (pressed === "\x1b" || pressed === "\x03") close()
    else if (pressed === "\r") await pick(asking.selected)
    else if (UP.has(pressed) || DOWN.has(pressed)) asking.selected = (asking.selected + (DOWN.has(pressed) ? 1 : -1) + count) % count
    // The number of a row takes it at once; with a time being written it is part of the time.
    else if (!asking.typing && /^[1-9]$/.test(pressed) && Number(pressed) <= rowCount()) await pick(Number(pressed) - 1)
    else if (pressed === "\x7f" || pressed === "\b") {
      if (!asking.typed) asking.typing = false
      asking.typed = Array.from(asking.typed).slice(0, -1).join("")
    } else if (pressed === "\x15") asking.typed = ""
    else if (/^[^\x00-\x1f\x7f]+$/.test(pressed)) type(pressed)
    requestFrame()
    return true
  }
  function paste(text: string): boolean {
    if (!asking) return false
    type(text.replace(/[\x00-\x1f\x7f-\x9f]+/g, " ").trim())
    requestFrame()
    return true
  }

  function overlay(options: { width: number; height: number; ascii: boolean }): CardOverlay | undefined {
    if (!asking) return undefined
    const layout = modalLayout({ width: options.width, height: options.height, requested: Math.min(CARD_WIDTH, options.width - 4) })
    if (!layout) return void queueMicrotask(close)
    const g = marksFor(options.ascii)
    const { typing, typed, choices } = asking
    const rows: { label: string; when: string }[] = offered().map((choice) => ({ label: choice.label, when: snoozeLabel(choice.until, now()) }))
    if (!typing) rows.push({ label: "Another time", when: "write it" })
    const caret = { text: " ", bg: "primary" as const }
    const list = rows.map((row, at): Line => {
      const picked = at === asking!.selected
      const line = fit(spread([{ text: picked ? `${g.pick} ` : "  ", fg: "primary" }, ...(typing ? [] : [{ text: `${at + 1}  `, fg: "muted" as const }]), { text: row.label, fg: "text", ...(picked ? { bold: true } : {}) }], [{ text: row.when, fg: "muted" }], layout.inner), layout.inner)
      return picked ? line.map((span) => ({ ...span, bg: "element" as const })) : line
    })
    const enter = options.ascii ? "enter" : "↵"
    const arrows = options.ascii ? "up/down" : "↑↓"
    const body: Line[] = [
      typing ? [{ text: `${g.pick} `, fg: "primary" }, ...(typed ? [{ text: typed, fg: "text" as const, bold: true }, caret] : [caret, { text: "2h, tomorrow, monday 9:00", fg: "muted" as const }])] : [{ text: "Out of the list until", fg: "muted" }],
      [],
      ...(list.length ? list : [[{ text: typed.trim() ? "Not a time yet" : "", fg: "muted" as const }]]),
      // The card keeps its height while a time is typed.
      ...Array.from({ length: Math.max(0, choices.length + 1 - Math.max(1, list.length)) }, (): Line => []),
      [],
      [{ text: typing ? `${enter} leave it for later  esc close` : `${enter} or its number  ${arrows} move  esc close`, fg: "muted" }],
    ]
    const drawn = modalCard({ title: "Later", body, layout, width: options.width, height: options.height })
    card = { top: drawn.top + (layout.airy ? 5 : 3), left: drawn.left, width: layout.cardWidth }
    return drawn
  }

  /** The notice still shows and no key has been pressed since: the key that undoes is its own. So it is while the answer to one is on its way. */
  const offering = () => waitingLine > 0 || fresh && last?.toast !== undefined && last.toast === ctx.toasts.current
  /** One key or a paste, before anything else reads it. The undo when it was its key; any other ends the offer, and the key is its own again. */
  function claim(key: string): Promise<void> | undefined {
    if (!fresh && !waitingLine) return undefined
    const early = waitingLine > 0
    const taken = offering() && takesBack(state.bindings, key)
    fresh = false
    if (!taken) return undefined
    ctx.toasts.dismiss()
    return undo(early ? asked : undefined)
  }
  /** What the notice names for its undo: the key that works now in this terminal, or nothing when no key of this screen does. `undefined`: not its notice. */
  function undoKey(toast: Toast): string | undefined {
    if (!last || last.toast !== toast) return undefined
    if (fresh || state.sidebarFocus) return takeBackKey(state.bindings) ?? (state.sidebarFocus ? "u" : "enter")
    return ctx.editor.isEmpty() ? "enter" : ""
  }

  return {
    tuck, later, ask, undo, bring, claim, undoKey,
    /** `/tuck undo`: the last one taken back, or this chat brought to the list when there is none. */
    undoOrBring: (id: SessionId) => last ? undo() : bring(id),
    /** The key on a row of the list: away when it is in the list, back when it is not. */
    toggle: (id: SessionId, from: From = {}) => { const held = find(id); return held && isAway(held) ? bring(id) : tuck(id, from) },
    isOpen: () => asking !== undefined, key, paste, overlay,
  }
}
