import type { SessionMetaInput } from "@mendcode/protocol"
import type { AppContext } from "./context"

export function createSessionLifecycle(ctx: AppContext, reload: () => Promise<void>, deps: Parameters<typeof import("./chat-place").createChatPlace>[1]) {
  const { input, state, fail, say } = ctx
  /** Tuck away, Later and their undo: loaded by the first of them. */
  const chatPlace = async () => {
    if (state.chatPlace) return state.chatPlace
    const { createChatPlace } = await import("./chat-place")
    // Two keys may wait for the same load: both get the one that holds the undo.
    return state.chatPlace ??= createChatPlace(ctx, deps)
  }
  async function meta(request: SessionMetaInput, sessionId = state.sessionId) {
    if (input.remote) return fail("Session metadata is local only")
    const reply = await input.send({ type: "session.meta", sessionId, input: request })
    if (!reply.ok) return fail(reply.error.message)
    say(request.action.replaceAll("_", " "), "success")
    await reload()
  }
  async function titleCommand(args: string) {
    if (args.trim() !== "regenerate") return say("/title regenerate", "warning")
    await meta({ action: "regenerate_title" })
  }
  async function pinCommand(args: string) {
    if (args && args !== "on" && args !== "off") return say("/pin [on|off]", "warning")
    await meta({ action: "pin", pinned: args !== "off" })
  }
  async function snoozeCommand(args: string) {
    const place = await chatPlace()
    if (args.trim()) await place.later(state.sessionId, args)
    else place.ask(state.sessionId)
  }
  async function tuckCommand(args: string) {
    if (args === "undo") return (await chatPlace()).undoOrBring(state.sessionId)
    if (args === "rules off") return meta({ action: "rules", disabled: true })
    if (args === "rules pr") return meta({ action: "rules", prClosed: true, disabled: false })
    const days = /^rules inactive ([1-9]\d*)$/.exec(args)
    if (days) {
      if (Number(days[1]) > 3650) return say("inactive days: 1–3650", "warning")
      return meta({ action: "rules", inactiveDays: Number(days[1]), disabled: false })
    }
    if (args.startsWith("rules")) return say("/tuck rules off|pr|inactive N", "warning")
    if (args === "check") return meta({ action: "check" })
    await (await chatPlace()).tuck(state.sessionId, args ? { reason: args } : {})
  }
  async function prMetadata(args: string): Promise<boolean> {
    const [action, ...rest] = args.trim().split(/\s+/)
    if (action !== "link" && action !== "unlink" && action !== "refresh") return false
    await meta({ action: action === "link" ? "link_pr" : action === "unlink" ? "unlink_pr" : "check", ...(rest.length ? { pr: rest.join(" ") } : {}) })
    return true
  }
  return { titleCommand, pinCommand, tuckCommand, snoozeCommand, chatPlace, prMetadata }
}
