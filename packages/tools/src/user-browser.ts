/** What the model may ask of the user's own Chromium browser through the MendCode extension; the daemon owns the bridge. */
export type UserBrowserInput =
  | { action: "status" }
  | { action: "install"; visual?: boolean }
  | { action: "allow_site"; origin: string }
  | { action: "open"; url: string }
  | { action: "tabs" }
  | { action: "read"; tabId: number; offset?: number }
  | { action: "batch"; tabId: number; origin: string; steps: BrowserStep[]; timeoutMs: number }
  | { action: "click"; tabId: number; selector: string }
  | { action: "type"; tabId: number; selector: string; text: string; submit?: boolean }
  | { action: "close"; tabId: number }
  | { action: "all_tabs" }
  | { action: "organize_tabs"; plan: TabPlan }
  | { action: "undo_tabs" }
  | { action: "bookmark_tabs"; tabIds: number[]; folder: string; close?: boolean }

export const TAB_GROUP_COLORS = ["grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"] as const

/** What `organize_tabs` applies, in the order the extension runs it: unpin, close, group, move, pin. */
export type TabPlan = {
  groups?: Array<{ title?: string | undefined; color?: (typeof TAB_GROUP_COLORS)[number] | undefined; tabIds: number[]; groupId?: number | undefined; collapsed?: boolean | undefined }> | undefined
  move?: Array<{ tabId: number; index: number; windowId?: number | undefined }> | undefined
  pin?: number[] | undefined
  unpin?: number[] | undefined
  close?: number[] | undefined
}

export type BrowserStep = {
  op: string; selector?: string | undefined; expect?: string | undefined; to?: string | undefined
  url?: string | undefined; key?: string | undefined; text?: string | undefined; capture?: string | undefined
  x?: number | undefined; y?: number | undefined; ms?: number | undefined; timeoutMs?: number | undefined
  scope?: string | undefined
}
export type UserBrowserOutcome = { ok: true; text: string; images?: { mime: 'image/jpeg'; bytes: Uint8Array }[] } | { ok: false; error: string }

export type UserBrowserPort = {
  run(input: UserBrowserInput, signal: AbortSignal): Promise<UserBrowserOutcome>
}

/** The title of the tab group the extension keeps for MendCode in the user's browser. */
export const USER_BROWSER_GROUP_TITLE = "MendCode"

/** `https://example.com/a?b` -> `https://example.com`; only http(s) origins are sites the user can allow. */
export function siteOrigin(raw: string): { ok: true; origin: string } | { ok: false; error: string } {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return { ok: false, error: `not a valid absolute URL: ${raw.slice(0, 120)}` }
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { ok: false, error: `only http and https sites can be used, not ${parsed.protocol}` }
  if (parsed.username || parsed.password) return { ok: false, error: "URLs with embedded credentials are refused" }
  return { ok: true, origin: parsed.origin }
}
