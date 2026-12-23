import { PROGRAM_NAME } from "@mendcode/program"
import { isMachineNotice } from "./reply-language"

/**
 * A prompt that talks about the bots of another app gets one line saying how to reach them (docs/agents.md "Hermes bots"): what they do
 * is in no file and no session here, so a model looked in both and answered that nobody was working. Only a message with the word
 * `bot` or a bot's own name has it, and only once such bots were listed: no other turn carries a word more.
 *
 * Pure text, no I/O: the daemon loads this module with the first prompt after a connector listed its bots.
 */
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
/** Code, paths and addresses name things, not the user's bots. */
const CODE = /`[^`]*`|\S*[/\\]\S*/g

/** Whether `text` speaks of bots, or of one of `ids` (a connector's ids: `ada`). The app's root profile has no name of its own to match. */
export function mentionsBots(text: string, ids: readonly string[]): boolean {
  if (!ids.length || !text.trim() || isMachineNotice(text)) return false
  const words = new Set(plain(text.replace(CODE, " ")).split(/[^\p{L}\p{N}_-]+/u))
  return words.has("bot") || words.has("bots") || ids.some((id) => id !== "default" && words.has(plain(id)))
}

/** The line added to that message. */
export const BOTS_NOTE = `If this is about the user's bots: they work in their own app, not in files or sessions here. With the shell, \`${PROGRAM_NAME} bot list\` says who is working and on what, \`${PROGRAM_NAME} bot read NAME\` shows one's last chat, and \`${PROGRAM_NAME} bot send NAME "text"\` messages one and prints its answer (only when the user asks for that). Run it yourself before answering.`
