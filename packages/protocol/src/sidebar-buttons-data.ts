/**
 * The buttons on the left list's top row (`sidebarButtons` in the /customize profile, docs/sidebar.md "The button row"). Data only, so
 * the profile can be checked without loading the client. A button is an icon, an optional label and an action in the keymap's own
 * vocabulary; `newChat` is the one the list draws itself (`active`, of profiles saved when the list had that button, is accepted and
 * draws nothing), `ext:<id>` is a button an extension registered with
 * `api.sidebarButton`, and anything else is a keymap action (`usage`, `sidebar.search`, `command:<name>`, `page:<id>`, `modal:<id>`,
 * `action:<id>`), so a button can run whatever a key can.
 */
export const SIDEBAR_BUTTONS_DEFAULT = "newChat"
/** The most buttons on the row, and the longest list text. */
export const SIDEBAR_BUTTONS_MAX = 6
export const SIDEBAR_BUTTONS_TEXT_MAX = 240
export const SIDEBAR_BUTTON_ICON_MAX = 8
export const SIDEBAR_BUTTON_LABEL_MAX = 16

/** The button the list draws itself. */
export const SIDEBAR_BUILTIN_BUTTONS = ["newChat"] as const
const EXTENSION_BUTTON = /^ext:[a-z0-9_-]{1,32}$/
const NAMED_ACTION = /^(?:command|page|modal|action):[A-Za-z0-9_.:-]{1,40}$/
const KEYMAP_ACTION = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/
const CONTROL = /[\x00-\x1f\x7f-\x9f|,]/

export type SidebarButtonSpec = { token: string; icon?: string; label?: string }

/** Whether `token` names a button: one of the list's own, an extension's, or a keymap action. */
export const isSidebarButtonToken = (token: string): boolean => token === "newChat" || EXTENSION_BUTTON.test(token) || NAMED_ACTION.test(token) || KEYMAP_ACTION.test(token)
/** The id of the extension a `ext:<id>` token names, or undefined for any other token. */
export const sidebarButtonExtension = (token: string): string | undefined => EXTENSION_BUTTON.test(token) ? token.slice("ext:".length) : undefined

/** One entry, `token`, `token|icon` or `token|icon|label` (either part may be empty); undefined when it is not usable. */
function parseEntry(entry: string): SidebarButtonSpec | undefined {
  const [token = "", icon = "", ...rest] = entry.split("|").map((part) => part.trim())
  const label = rest.join("|")
  if (!isSidebarButtonToken(token)) return undefined
  if ([...icon].length > SIDEBAR_BUTTON_ICON_MAX || [...label].length > SIDEBAR_BUTTON_LABEL_MAX || CONTROL.test(icon) || /[\x00-\x1f\x7f-\x9f]/.test(label)) return undefined
  return { token, ...(icon ? { icon } : {}), ...(label ? { label } : {}) }
}

/** The buttons of a `sidebarButtons` text, in order, each token once; `none` and an empty text give none, unusable entries are skipped. */
export function parseSidebarButtons(text: string): SidebarButtonSpec[] {
  if (text.trim() === "none") return []
  const seen = new Set<string>()
  const specs: SidebarButtonSpec[] = []
  for (const entry of text.split(",")) {
    const spec = parseEntry(entry)
    if (!spec || seen.has(spec.token)) continue
    seen.add(spec.token)
    specs.push(spec)
    if (specs.length === SIDEBAR_BUTTONS_MAX) break
  }
  return specs
}

/** The text of a list of buttons: what `parseSidebarButtons` reads back. */
export const sidebarButtonsText = (specs: readonly SidebarButtonSpec[]): string => specs.length ? specs.map((spec) => [spec.token, ...(spec.icon || spec.label ? [spec.icon ?? "", ...(spec.label ? [spec.label] : [])] : [])].join("|")).join(",") : "none"

/** One-line problems of a `sidebarButtons` value. */
export function sidebarButtonsProblems(value: unknown): string[] {
  if (typeof value !== "string") return ["sidebarButtons: expected a comma list such as newChat,usage"]
  if (value.length > SIDEBAR_BUTTONS_TEXT_MAX) return [`sidebarButtons: at most ${SIDEBAR_BUTTONS_TEXT_MAX} characters`]
  if (value.trim() === "" || value.trim() === "none") return []
  const entries = value.split(",").map((entry) => entry.trim()).filter(Boolean)
  if (entries.length > SIDEBAR_BUTTONS_MAX) return [`sidebarButtons: at most ${SIDEBAR_BUTTONS_MAX} buttons`]
  for (const entry of entries) {
    if (!parseEntry(entry)) return [`sidebarButtons: "${entry}" is not a button (newChat, ext:<id>, a keymap action, command:<name>, page:<id>, modal:<id> or action:<id>, then optionally |icon|label)`]
  }
  return []
}

/** The list as stored: valid entries once each, `none` kept, an empty or unusable text the default. */
export function normalizeSidebarButtons(raw: unknown): string {
  if (typeof raw !== "string" || sidebarButtonsProblems(raw).length || raw.trim() === "") return SIDEBAR_BUTTONS_DEFAULT
  return sidebarButtonsText(parseSidebarButtons(raw))
}
