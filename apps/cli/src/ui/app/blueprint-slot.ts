import type { SessionEvent } from "@mendcode/protocol"
import type { Line } from "../theme"
import type { AppContext, AppState } from "./context"
import type { BlueprintView } from "../../view/blueprint-panel"

export type BlueprintSlotState = BlueprintView & { sessionId: string; focused: boolean }

/** A Blueprint has the right slot of the chat on screen (docs/blueprints.md). Read every frame, so it loads nothing. */
export const blueprintShown = (state: Pick<AppState, "blueprint" | "sessionId">): boolean => state.blueprint?.sessionId === state.sessionId

/** The chat is in plan mode for its own sake: with a draft beside it the panel already says what goes on, so nothing names the mode. */
export const namesPlan = (state: Pick<AppState, "blueprint" | "sessionId" | "transcript">): boolean =>
  state.transcript.permissionMode === "plan" && !(blueprintShown(state) && state.blueprint?.view === "draft")

/** Rows of the sheet a terminal too narrow for the right slot gives it: its head and foot, or half the screen while it has the keyboard. */
export const blueprintSheet = (state: Pick<AppState, "blueprint">, room: number): number => Math.min(room, state.blueprint?.focused ? 18 : 3)

/**
 * The part of Blueprints that is always there: it notices that this chat may have a draft open (it is in plan mode) and loads the rest
 * then, or with the first `/blueprints`. A chat never in plan mode costs one comparison a frame.
 */
export function createBlueprintSlot(ctx: AppContext) {
  const { state, requestFrame } = ctx
  let loading: Promise<ReturnType<typeof import("./blueprints").createBlueprints>> | undefined
  let ready: ReturnType<typeof import("./blueprints").createBlueprints> | undefined
  const load = () => (loading ??= import("./blueprints").then((module) => (ready = module.createBlueprints(ctx))))
  let seen = ""
  const calls = new Set<string>()
  const refresh = () => void load().then((panel) => panel.refresh())
  return {
    /** Every frame of a chat: asks once when it entered plan mode or left it with a draft on screen. */
    watch() {
      const plan = state.transcript.permissionMode === "plan"
      const key = `${state.sessionId}:${plan}`
      if (key === seen) return
      seen = key
      if (plan || blueprintShown(state)) refresh()
    },
    /** The document changed when a `blueprint` call ended; a draft may also have opened in a chat already in plan mode. */
    note(event: SessionEvent | { type: "settings.changed" }) {
      if (state.transcript.permissionMode !== "plan") return
      // Blueprints may have been turned off, which ends the draft on screen.
      if (event.type === "settings.changed") { if (blueprintShown(state)) refresh() }
      else if (event.type === "item.started" && /blueprint/i.test(String(event.meta?.tool ?? ""))) calls.add(event.itemId)
      else if (event.type === "item.completed" && calls.delete(event.itemId)) refresh()
    },
    draftOpen: async () => (await load()).draftOpen(),
    command: async (args: string) => (await load()).command(args),
    /** Its keys and clicks, while it is on screen. */
    key: (raw: string, area: { left: number; top: number; width: number; height: number }): boolean => (blueprintShown(state) && ready ? ready.key(raw, area) : false),
    rows: (width: number, height: number): Line[] => ready?.rows(width, height) ?? [],
    focus(on: boolean) { if (state.blueprint) { state.blueprint.focused = on; requestFrame() } },
  }
}
