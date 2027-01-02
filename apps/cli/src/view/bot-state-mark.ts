import type { BotState } from "@mendcode/protocol"
import type { ColorName, Glyphs } from "../ui/theme"

/** Which name of the glyph set marks a bot in each state; the set (ASCII, Unicode, Nerd) decides how it looks. */
const BOT_MARK = { working: "botWorking", idle: "botIdle", waiting: "botWaiting", problem: "botProblem", offline: "botIdle" } as const satisfies Record<ShownState, keyof Glyphs>

/** A bot's state as a list shows it: what a bot does is not known while its app does not answer, so its rest reads as `offline`. */
export type ShownState = BotState | "offline"
export const shownState = (bot: { state: BotState; stale?: boolean | undefined }): ShownState => bot.stale && bot.state === "idle" ? "offline" : bot.state
export const STATE_WORD: Record<ShownState, string> = { working: "working", idle: "idle", waiting: "waiting", problem: "problem", offline: "offline" }
export const STATE_FG: Record<ShownState, ColorName> = { working: "primary", idle: "muted", waiting: "warning", problem: "error", offline: "muted" }

/** A bot's state mark in the given glyph set: `●` working, `◌` idle, `…` waiting, `!` problem (`*`, `o`, `~`, `!` in ASCII). */
export const botStateMark = (state: ShownState, set: Glyphs): string => set[BOT_MARK[state]]
