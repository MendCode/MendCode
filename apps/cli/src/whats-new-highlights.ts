import fs from "node:fs"
import path from "node:path"
import type { Highlight, HighlightNeed } from "./whats-new-highlights/types"
import { packedHighlights } from "./whats-new-highlight-files" with { type: "macro" }

// Bun embeds every file; adding a highlight needs no registry edit. Loaded only by /whatsnew.
export const highlights: Highlight[] = packedHighlights()
export type Preferences = { seen: string[]; dismissed: string[]; used: string[] }
export const emptyPreferences = (): Preferences => ({ seen: [], dismissed: [], used: [] })
export function readPreferences(dataDir?: string): Preferences {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(dataDir!, "tui", "whats-new.json"), "utf8"))
    const strings = (v: unknown): string[] => Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []
    return { seen: strings(value.seen), dismissed: strings(value.dismissed), used: strings(value.used) }
  } catch { return emptyPreferences() }
}
export function savePreferences(dataDir: string | undefined, value: Preferences) {
  if (!dataDir) return
  try {
    const file = path.join(dataDir, "tui", "whats-new.json")
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(value) + "\n")
  } catch { /* Unwritable preferences must not prevent reading the page. */ }
}

/** What the terminal already holds about the user, counted from its own lists. */
export type HighlightFacts = { /** Chats a hub owns. */ hubChats: number; /** Folders with a chat. */ folders: number; chats: number; bots: boolean }
export const MAX_FOR_YOU = 4
export const MAX_FIXED = 3

const count = (amount: number, word: string) => `${amount} ${word}${amount === 1 ? "" : "s"}`

/** Why a highlight is shown, only from a fact that holds; undefined when it does not. */
function reasonFor(need: HighlightNeed, facts: HighlightFacts): string | undefined {
  if (need === "hub") return facts.hubChats ? `you have ${count(facts.hubChats, "chat")} on a hub` : undefined
  if (need === "bots") return facts.bots ? "you have bots on this machine" : undefined
  if (need === "folders") return facts.folders > 1 ? `you have chats in ${count(facts.folders, "folder")}` : undefined
  return facts.chats > 1 ? `you have ${count(facts.chats, "chat")}` : undefined
}

/**
 * The highlights for this user, with no model: the most striking first (`rank`), then those about something they do not have, then
 * the commands they already use. A fix of something they do not have is left out: it never affected them.
 */
export function localHighlights(facts: HighlightFacts, preferences: Preferences) {
  const ready = highlights.filter((highlight) => !preferences.dismissed.includes(highlight.id)).map((highlight) => {
    const reason = highlight.for ? reasonFor(highlight.for, facts) : undefined
    return { ...highlight, reason: reason ?? "", missing: Boolean(highlight.for) && !reason, used: preferences.used.includes(highlight.command), seen: preferences.seen.includes(highlight.id) }
  }).sort((a, b) => Number(a.used) - Number(b.used) || Number(a.missing) - Number(b.missing) || a.rank - b.rank)
  return [...ready.filter((highlight) => !highlight.fixed).slice(0, MAX_FOR_YOU), ...ready.filter((highlight) => highlight.fixed && !highlight.missing).slice(0, MAX_FIXED)]
}
