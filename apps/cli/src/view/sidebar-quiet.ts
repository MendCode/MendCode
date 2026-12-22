import { textWidth, truncateEnd } from "./wrap"
export type { SidebarStyle } from "./tui-profile"

/**
 * Pure text helpers for the quiet look of the left list (`sidebarStyle: quiet`, see `SIDEBAR_STYLES`); loaded with the list,
 * never at start.
 */

/** How far back from the cut a word boundary may be, as a share of the room, before the cut falls mid-word instead. */
const WORD_REACH = 0.25
/** Quiet, automatic count: the folded projects listed after the open ones before the rest wait behind `N more projects`. */
export const QUIET_FOLDED_PROJECTS = 6

/**
 * A title cut at the end of its last whole word that fits, with an ellipsis: `Redesign the onboarding…` rather than `Redesign the onboarding fl…`.
 * When the last word boundary would waste more than about a third of the room, the cut stays where the room ends.
 */
export function truncateWords(text: string, width: number): string {
  if (width <= 0) return ""
  if (textWidth(text) <= width) return text
  const cut = truncateEnd(text, width).slice(0, -1)
  // The cut falls on a boundary already: the last word is whole.
  if (text.startsWith(cut) && /\s/.test(text.charAt(cut.length))) return `${cut.trimEnd().replace(/[·,:;–-]+$/, "").trimEnd()}…`
  const space = cut.trimEnd().lastIndexOf(" ")
  if (space <= 0 || textWidth(cut.slice(0, space)) < width * (1 - WORD_REACH)) return `${cut.trimEnd()}…`
  return `${cut.slice(0, space).replace(/[\s·,:;–-]+$/, "")}…`
}

/** A bot's name cut only between its parts (a space, `-`, `_` or `.`): `release notes…`, never `release no…`, unless its first part alone does not fit. */
export function wholeParts(name: string, width: number): string {
  if (textWidth(name) <= width) return name
  let kept = ""
  for (const match of name.matchAll(/[\s._-]+/g)) if (match.index > 0 && textWidth(name.slice(0, match.index)) < width) kept = name.slice(0, match.index)
  return kept ? `${kept}…` : truncateEnd(name, width)
}

/**
 * A project name kept at both ends: `telemetry…standard`, so two names that share a prefix stay apart. The tail is the last part
 * after a `-`, `_` or `.` when it fits in half the room; a name without one is cut at the end.
 */
export function truncateName(name: string, width: number): string {
  if (width <= 0) return ""
  if (textWidth(name) <= width) return name
  const at = Math.max(name.lastIndexOf("-"), name.lastIndexOf("_"), name.lastIndexOf("."))
  const tail = at > 0 ? name.slice(at + 1) : ""
  if (!tail || textWidth(tail) > Math.floor((width - 1) / 2)) return truncateEnd(name, width)
  // The head gets the room left of the tail and the joining ellipsis; a head that fits it exactly loses its last character instead.
  const cut = truncateEnd(name.slice(0, at), width - textWidth(tail))
  const head = (cut.endsWith("…") ? cut.slice(0, -1) : [...cut].slice(0, -1).join("")).replace(/[-_.]+$/, "")
  const kept = `${head}…${tail}`
  return textWidth(kept) <= width ? kept : truncateEnd(name, width)
}
