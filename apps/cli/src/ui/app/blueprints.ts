import type { Blueprint, BlueprintList } from "@mendcode/protocol"
import { featureOn } from "@mendcode/protocol/wire"
import { blueprintPanel, type BlueprintAction, type BlueprintHit } from "../../view/blueprint-panel"
import { gatedHint } from "../../view/commands"
import { actionHint } from "../keymap"
import type { BlueprintSlotState } from "./blueprint-slot"
import type { AppContext } from "./context"
import { asciiChrome } from "./glyph-mode"

const USAGE = "usage: /blueprints [new|plan|build|close]"
const MOUSE = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/

/**
 * A chat's Blueprint in the right slot, and `/blueprints`: the project's list there (docs/blueprints.md). The daemon opens the draft, keeps the
 * chat from building and writes the document; this draws what it answers and sends the buttons. Loaded with the first draft or command.
 */
export function createBlueprints(ctx: AppContext) {
  const { input, state, say, fail, requestFrame } = ctx
  let drawn: { hits: BlueprintHit[]; maxScroll: number; height: number } = { hits: [], maxScroll: 0, height: 0 }
  /** The chats with a request on its way: one at a time each. */
  const busy = new Set<string>()
  let asked = 0
  const clean = (message: string) => message.replace(/^\[[A-Z_-]+\]:\s*/, "")

  async function read(openOnly: boolean): Promise<BlueprintList | undefined> {
    const sessionId = state.sessionId, turn = ++asked
    const reply = await input.send({ type: "blueprint.list", sessionId, ...(openOnly ? { openOnly: true } : {}) })
    if (sessionId !== state.sessionId || turn !== asked) return undefined
    // A daemon from before Blueprints refuses the command: a chat in plan mode is then only that.
    if (!reply.ok) { if (!openOnly) fail(clean(reply.error.message)); return undefined }
    return reply.result as BlueprintList | undefined
  }

  const show = (next: Partial<BlueprintSlotState> & Pick<BlueprintSlotState, "view">) => {
    state.blueprint = { sessionId: state.sessionId, selected: 0, scroll: 0, focused: false, ...next }
    if (state.blueprint.focused) { state.sidebarFocus = false; state.rightFocus = false }
    requestFrame()
  }

  /** The draft as the daemon has it now: shown when there is one, gone when it ended. The list stays while the user looks at it. */
  async function refresh() {
    const list = await read(true)
    if (!list) return
    const now = state.blueprint?.sessionId === state.sessionId ? state.blueprint : undefined
    if (list.draft) {
      if (now && now.view !== "draft") return
      show({ view: "draft", blueprint: list.draft.blueprint, more: !list.draft.blueprint && list.more, scroll: now?.scroll ?? 0, focused: now?.focused ?? false })
    } else if (now?.view === "draft") { state.blueprint = undefined; requestFrame() }
  }

  /** Asked on its own, so a read of the panel that a newer one replaced does not decide it. */
  async function draftOpen(): Promise<boolean> {
    const reply = await input.send({ type: "blueprint.list", sessionId: state.sessionId, openOnly: true }).catch(() => undefined)
    return reply?.ok === true && !!(reply.result as BlueprintList | undefined)?.draft
  }

  async function openList() {
    const answer = await read(false)
    if (!answer) return
    show({ view: "list", list: answer.blueprints ?? [], more: answer.more, focused: true })
  }

  async function act(action: "start" | "resume" | "close" | "plan" | "build", blueprint?: Blueprint) {
    const sessionId = state.sessionId
    if (busy.has(sessionId)) return
    busy.add(sessionId)
    // The answer belongs to the chat that asked: another one opened meanwhile keeps its own panel.
    const here = () => state.sessionId === sessionId
    try {
      const reply = await input.send({ type: "blueprint.act", sessionId, action, ...(blueprint ? { path: blueprint.path } : {}) })
      if (!reply.ok) {
        if (here() && state.blueprint?.sessionId === sessionId) state.blueprint.error = clean(reply.error.message)
        else say(clean(reply.error.message), "warning")
        return requestFrame()
      }
      if (state.blueprint?.sessionId === sessionId) state.blueprint = undefined
      if (here() && (action === "start" || action === "resume")) await refresh()
    } catch (error) {
      fail(`the daemon did not answer: ${error instanceof Error ? error.message : String(error)}`)
    } finally { busy.delete(sessionId); requestFrame() }
  }

  function run(action: BlueprintAction) {
    const now = state.blueprint
    if (!now) return
    delete now.error
    if (action.kind === "open") {
      const entry = now.list?.[action.index]
      if (entry) show({ view: "read", blueprint: entry, list: now.list, more: now.more, selected: action.index, focused: true })
    } else if (action.kind === "back") show({ view: "list", list: now.list, more: now.more, selected: now.selected, focused: true })
    else if (action.kind === "close") {
      if (now.view === "draft") void act("close")
      // Closing the list leaves the chat as it was: its own draft, if it has one, comes back.
      else { state.blueprint = undefined; requestFrame(); void refresh() }
    } else void act(action.kind, now.blueprint)
  }

  async function command(args: string) {
    const word = args.trim().toLowerCase()
    if (!featureOn(state.settingsNow, "blueprints")) return say(`/blueprints · ${gatedHint("blueprints", state.settingsNow) ?? "off"}`, "info")
    if (!word) return openList()
    if (word === "new") return act("start")
    if (word === "plan" || word === "build" || word === "close") {
      const now = state.blueprint?.sessionId === state.sessionId ? state.blueprint : undefined
      if (now?.view === "list" && word !== "close") return say("open one of the list first", "info")
      if (now && now.view !== "draft" && word === "close") return run({ kind: "close" })
      return act(word, now?.view === "read" ? now.blueprint : undefined)
    }
    say(USAGE, "warning")
  }

  function key(raw: string, area: { left: number; top: number; width: number; height: number }): boolean {
    const now = state.blueprint
    if (!now) return false
    const mouse = MOUSE.exec(raw)
    if (mouse) {
      const button = Number(mouse[1]), col = Number(mouse[2]) - 1 - area.left, row = Number(mouse[3]) - 1 - area.top
      const inside = col >= 0 && col < area.width && row >= 0 && row < area.height
      if (!inside) {
        if (button === 0 && mouse[4] === "M" && now.focused) { now.focused = false; requestFrame() }
        return false
      }
      if (button === 64 || button === 65) {
        const by = (button === 65 ? 1 : -1) * state.tuiProfile.wheelLines
        if (now.view === "list") now.selected = Math.max(0, Math.min((now.list?.length ?? 1) - 1, now.selected + Math.sign(by)))
        else now.scroll = Math.max(0, Math.min(drawn.maxScroll, now.scroll + by))
        requestFrame()
      } else if (button === 0 && mouse[4] === "M") {
        const hit = drawn.hits.find((entry) => entry.row === row && col >= entry.from && col < entry.to)
        if (hit) run(hit.action)
      }
      return true
    }
    if (raw === "\x1b}") {
      now.focused = !now.focused
      if (now.focused) { state.sidebarFocus = false; state.rightFocus = false }
      requestFrame()
      return true
    }
    if (!now.focused) return false
    // Control keys keep their meaning (ctrl+c stops the turn); every other key is the panel's while it has the keyboard.
    if (raw.length === 1 && raw < " " && raw !== "\r" && raw !== "\x1b") return false
    const step = raw === "\x1b[A" ? -1 : raw === "\x1b[B" ? 1 : raw === "\x1b[5~" ? -drawn.height : raw === "\x1b[6~" ? drawn.height : 0
    if (raw === "\x1b") {
      if (now.view === "read") run({ kind: "back" })
      else if (now.view === "list") run({ kind: "close" })
      else { now.focused = false; requestFrame() }
    } else if (step) {
      if (now.view === "list") now.selected = Math.max(0, Math.min((now.list?.length ?? 1) - 1, now.selected + step))
      else now.scroll = Math.max(0, Math.min(drawn.maxScroll, now.scroll + step))
      requestFrame()
    } else if (raw === "\r" && now.view === "list") run({ kind: "open", index: now.selected })
    else if (raw === "x") run({ kind: "close" })
    else if (raw === "k" && now.view === "read") run({ kind: "resume" })
    else if ((raw === "p" || raw === "b") && now.view !== "list" && now.blueprint && !now.blueprint.open.length) run({ kind: raw === "p" ? "plan" : "build" })
    return true
  }

  function rows(width: number, height: number) {
    const now = state.blueprint
    if (!now) return []
    const panel = blueprintPanel({ ...now, width, height, now: ctx.now(), ascii: asciiChrome(state), focusKey: actionHint(state.bindings, "panel.focus") || undefined })
    drawn = { hits: panel.hits, maxScroll: panel.maxScroll, height }
    now.scroll = panel.scroll
    return panel.rows
  }

  return { command, refresh, draftOpen, key, rows }
}
