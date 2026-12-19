import type { BotState } from "@mendcode/protocol"
import type { Glyphs } from "../ui/theme"

/** Which name of the glyph set marks a bot in each state; the set (ASCII, Unicode, Nerd) decides how it looks. */
const BOT_MARK = { working: "botWorking", idle: "botIdle", waiting: "botWaiting", problem: "botProblem" } as const satisfies Record<BotState, keyof Glyphs>

/** A bot's state mark in the given glyph set: `●` working, `◌` idle, `…` waiting, `!` problem (`*`, `o`, `~`, `!` in ASCII). */
export const botStateMark = (state: BotState, set: Glyphs): string => set[BOT_MARK[state]]
