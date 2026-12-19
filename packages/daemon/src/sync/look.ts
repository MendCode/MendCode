import { readFileSync, statSync } from "node:fs"
import path from "node:path"
import { ACTIVATION_DENIED_PROFILE_KEYS, TUI_DEFAULTS, tuiProblems } from "@mendcode/protocol/wire"
import { parseProfile, updateProfile } from "@mendcode/program/profile-history"
import { canonical } from "./ingest"

/**
 * Look sync (docs/sync.md): the terminal profile keys that make a machine look and feel like another one, grouped so each group is
 * opted into on its own. `layout` is every portable key the other groups do not name. A key that depends on the terminal or the machine
 * (fonts, key protocol, mouse, notifications, folders, remembered visits) is never synced, and neither is one a profile may not set.
 */
export const LOOK_GROUPS = ["theme", "pet", "names", "layout"] as const
export type LookGroup = (typeof LOOK_GROUPS)[number]

const NAMED: Record<Exclude<LookGroup, "layout">, readonly string[]> = {
  theme: ["theme", "userTint", "statusColors", "quotaColor", "markdownColors", "headingStyle", "sessionAccent", "imageWaitColor"],
  pet: ["pet", "petSize", "homeMascot", "mascotMotion", "mascotSize", "activityMascot"],
  names: ["username", "userLabel", "userLead", "userIcon", "assistantName", "assistantLabel", "assistantLead", "assistantIcon", "productName", "tagline", "promptLead", "promptGlyphs", "doneSymbol", "placeholderText", "logoKind", "logoSize", "logoText", "customAscii", "footerText", "jumpText"],
}

/** Never synced: what depends on the terminal or the machine, or is remembered per machine. */
export const LOOK_MACHINE_KEYS: ReadonlySet<string> = new Set([
  "themeLock", "glyphs", "logoFont", "keyProtocol", "optionKeys", "scrollbarGlyphs", "wheelLines", "hyperlinks", "pasteBurst", "images", "transcriptImages", "imagePreview", "terminalTitle", "titleTemplate", "titleActivity",
  "notifyWhen", "activitySound", "sidebarHiddenProjects", "todayLastVisit", "tutorialDone", "slashCommands", "slashGroups", "quotaRefresh", "vimMode", "multiline", "escBacktrack", "escRetract", "queueRestore",
  "commentKey", "commentReplyKeys", "sidebarWidgets", "rightSidebar", "sidebarWidth",
])

const never = (key: string) => LOOK_MACHINE_KEYS.has(key) || ACTIVATION_DENIED_PROFILE_KEYS.has(key)
const named = new Set(Object.values(NAMED).flat())

/** The profile keys of the groups turned on. */
export function lookKeys(groups: readonly string[]): Set<string> {
  const keys = new Set<string>()
  for (const group of groups) {
    if (group === "layout") { for (const key of Object.keys(TUI_DEFAULTS)) if (!named.has(key) && !never(key)) keys.add(key) }
    else for (const key of NAMED[group as Exclude<LookGroup, "layout">] ?? []) if (!never(key)) keys.add(key)
  }
  return keys
}

/** `on`, `off` or a comma list of group names, as the command line gives it. */
export function parseLookGroups(text: string): LookGroup[] | { error: string } {
  if (text === "off") return []
  if (text === "on") return [...LOOK_GROUPS]
  const groups = text.split(",").map((word) => word.trim()).filter(Boolean)
  const unknown = groups.filter((group) => !(LOOK_GROUPS as readonly string[]).includes(group))
  if (!groups.length || unknown.length) return { error: `look groups are ${LOOK_GROUPS.join(", ")} (or on, off); not ${unknown.join(", ") || "empty"}` }
  return [...new Set(groups)] as LookGroup[]
}

const absent = "∅"
const same = (a: unknown, b: unknown) => (a === undefined ? absent : canonical(a)) === (b === undefined ? absent : canonical(b))

/**
 * Per key, three ways like the settings: a side that changed since the last sync wins over one that did not. When both changed (or there is
 * no last sync yet) the side whose profile file was written later wins. `null` means the key is removed on the other side.
 */
export function mergeLook(input: { keys: ReadonlySet<string>; local: Record<string, unknown>; remote: Record<string, unknown>; seen: Record<string, unknown> | undefined; localAt: number; remoteAt: number }) {
  const push: Record<string, unknown> = {}
  const take: Record<string, unknown> = {}
  for (const key of input.keys) {
    const [l, r, s] = [input.local[key], input.remote[key], input.seen?.[key]]
    if (same(l, r)) continue
    const localChanged = input.seen === undefined || !same(l, s)
    const remoteChanged = input.seen === undefined || !same(r, s)
    const mine = localChanged && (!remoteChanged || input.localAt >= input.remoteAt)
    if (mine) push[key] = l ?? null
    else take[key] = r ?? null
  }
  return { push, take }
}

const profilePath = (dir: string) => path.join(dir, "tui", "profile.json")

/** This machine's profile as stored, and when the file was last written. A missing or unreadable profile reads as empty. */
export function readLook(dir: string): { values: Record<string, unknown>; at: number } {
  try {
    const file = profilePath(dir)
    return { values: parseProfile(readFileSync(file, "utf8")), at: statSync(file).mtimeMs }
  } catch { return { values: {}, at: 0 } }
}

/** The values of `keys` in a profile. */
export const pickLook = (values: Record<string, unknown>, keys: ReadonlySet<string>) => Object.fromEntries(Object.entries(values).filter(([key]) => keys.has(key)))

/**
 * Writes a patch into the profile the way the terminal's own settings do (a backup first, atomically). Only keys of `keys` are written, and a
 * value the profile does not accept is skipped and named. Returns the keys written and the ones skipped.
 */
export function applyLook(dir: string, patch: Record<string, unknown>, keys: ReadonlySet<string>): { applied: string[]; skipped: string[] } {
  const applied: string[] = []
  const skipped: string[] = []
  const put: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(patch)) {
    if (!keys.has(key)) { skipped.push(key); continue }
    if (value !== null && tuiProblems({ [key]: value }).length) { skipped.push(key); continue }
    put[key] = value
    applied.push(key)
  }
  if (!applied.length) return { applied, skipped }
  updateProfile(profilePath(dir), (raw) => {
    const next = { ...raw }
    for (const [key, value] of Object.entries(put)) if (value === null) delete next[key]; else next[key] = value
    return next
  }, true)
  return { applied, skipped }
}
