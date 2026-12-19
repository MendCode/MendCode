import type { PackageInfo, PackagesReport } from "@mendcode/protocol"
import { glyphs as defaultGlyphs, type ColorName, type Glyphs, type Line } from "../ui/theme"
import { isWide } from "../ui/breakpoints"
import { panelGrid } from "./deck"
import { pickerFrame } from "./picker-frame"
import { relativeTime, shortenMiddle, truncateEnd } from "./session-list"
import { textWidth, wrap } from "./wrap"
import { PROGRAM_NAME } from "@mendcode/program"
import { pathMatches } from "./path-arguments"
import { describeOverride, keepable, overrideDetailRows, overrideListRows, profileTabsRow, sortOverrides, type ActivationRowView, type RawOverrideRow } from "./profile-overrides"

export type { ActivationRowView } from "./profile-overrides"

/** One profile's switchable resources (`c`): `resources` is undefined until the daemon answers. */
export type PackagesConfigState = { key: string; selected: number; resources?: Array<{ id: string; kind: string; name: string; enabled: boolean }> }
/** What a profile's activation overrides right now (`o`): `selected` is the row, `key` the profile. */
export type PackagesOverridesState = { key: string; selected: number }
/** What the install step shows of a source before anything is kept: a local folder is read and checked; npm and git are only fetched on install. */
export type InstallPreview = { source: string; name?: string; version?: string; /** The version installed now, when the source replaces it. */ from?: string; description?: string; contents?: PackageInfo["contents"]; replaces?: boolean; errors: string[]; warnings: string[]; note?: string }
/** `i` installs, `u` updates: the source being typed (`text`), its folder completions, then the checked preview. `updating` names the installed profile `u` started from. */
export type PackagesInstallState = { text: string; scope: PackageInfo["source"]; step: "source" | "checking" | "preview" | "installing"; matches: string[]; selected: number; preview?: InstallPreview; error?: string; updating?: { name: string; from: string | undefined }; /** Which check or install this step waits for: one that ends after its step was closed changes no other. */ run?: number }
/** A removed profile still in the Trash (`t`): `daysLeft` is how long it can still be restored. */
export type TrashRow = { name: string; scope: PackageInfo["source"]; version?: string; description?: string; removedAt: number; daysLeft: number }
/** `rows` is undefined until the Trash folder has been read. */
export type PackagesTrashState = { selected: number; rows?: TrashRow[] }
/** A removal `z` can take back: the profile and whether it was on. */
export type RemovedProfile = { name: string; scope: PackageInfo["source"]; key: string; wasOn: boolean }
/** `keys`: the `?` list of every key replaces the profile's detail. `marked` holds the keys `v` selected for one removal. */
export type PackagesPageState = { selected: number; confirm?: { key: string; keys?: string[] }; confirmAll?: boolean; scroll?: number; config?: PackagesConfigState; overrides?: PackagesOverridesState; keys?: boolean; install?: PackagesInstallState; marked?: string[]; undo?: RemovedProfile[]; trash?: PackagesTrashState }

/** What `/profiles` shows of the activation layer; built from the terminal's activation (see `activationView`). */
export type PackagesActivationView = { rows: ActivationRowView[]; owners: string[]; waiting: Array<{ package: string; owner: string; changes: string[] }>; conflicts: string[]; problems: string[] }

/** The activation as the page draws it; undefined when no enabled profile has one. */
export type ActivationLive = { result: { rows: RawOverrideRow[]; owners: Partial<Record<string, string>>; waiting: Array<{ package: string; owner: string; changes: string[] }>; conflicts: string[] }; problems: string[] }

export function activationView(live: ActivationLive | undefined): PackagesActivationView | undefined {
  if (!live) return undefined
  return {
    rows: live.result.rows.map(describeOverride),
    owners: Object.values(live.result.owners).filter((owner): owner is string => owner !== undefined),
    waiting: live.result.waiting,
    conflicts: live.result.conflicts,
    problems: live.problems,
  }
}

export type PackagesPageAction =
  | { type: "none" }
  | { type: "close" }
  | { type: "reload" }
  | { type: "marketplace" }
  | { type: "precedence" }
  | { type: "disable-all" }
  | { type: "enable"; key: string; enabled: boolean; switch?: boolean }
  | { type: "keep"; key: string; on: boolean }
  | { type: "remove"; name: string; scope: PackageInfo["source"] }
  | { type: "config"; key: string }
  | { type: "install-check"; source: string; scope: PackageInfo["source"] }
  | { type: "install"; source: string; scope: PackageInfo["source"]; replace: boolean }
  | { type: "remove-many"; targets: Array<{ name: string; scope: PackageInfo["source"] }> }
  | { type: "undo" }
  | { type: "trash" }
  | { type: "restore"; name: string; scope: PackageInfo["source"]; /** Set for a copy older than the newest of its profile. */ removedAt?: number }
  | { type: "resource"; key: string; resource: string; enabled: boolean }

const NONE: PackagesPageAction = { type: "none" }
const UP = new Set(["\x1b[A", "\x1bOA", "\x10", "k"])
const DOWN = new Set(["\x1b[B", "\x1bOB", "\x0e", "j"])
const MAX_DESCRIPTION_LINES = 4
const LABEL_WIDTH = 10
const STATE_WIDTH = 7
/** Every key of the list with what it does, for the `?` section; the header names only the first few. */
const PAGE_KEYS: ReadonlyArray<readonly [string, string]> = [
  ["↑↓ j k", "select"], ["space e", "turn on or off"], ["o", "what it overrides"], ["p", "precedence report"], ["c", "resources"],
  ["i", "install a profile"], ["u", "update from its source"], ["v", "mark for one removal"], ["d", "remove (to the Trash)"], ["z", "undo the last removal"], ["t", "Trash: restore"], ["x", "deselect all"], ["1 2 3", "takes over, installed, marketplace"], ["m", "marketplace"], ["[ ]", "scroll the detail"], ["r", "reload"], ["esc q", "back"], ["?", "hide keys"],
]
const HINTS = "↑↓ select · space on/off · i install · u update · d remove · t trash · ? keys · esc back"
const KEYS_HINTS = "↑↓ select · space on/off · i install · u update · d remove · t trash · ? hide keys · esc back"
const TRASH_HINTS = "↑↓ select · enter restore · esc back"
const OVERRIDES_HINTS = "↑↓ select · k keep yours · d profile off · esc back"
const CONFIG_HINTS = "↑↓ select · space/e on/off · esc back"
const CONFIRM_HINTS = "d/y remove · esc cancel"
const EMPTY = `no profiles · press i to install one, or: ${PROGRAM_NAME} profile install <folder|github:owner/repo>`
const INSTALL_HINTS = "enter check · tab complete folder · ↑↓ folders · esc back"
const INSTALL_PREVIEW_HINTS = "enter install · esc edit the source"
const INSTALL_BUSY_HINTS = "esc close"
const REMOTE_SOURCE = /^(npm:|github:|git:|https?:|ssh:|git@|[\w.-]+@[\w.-]+:)/
const SOURCE_FORMS = "A folder with mendcode-profile.json, npm:name@1.2.3, github:owner/repo#ref or git:URL"
const WIDE_HEIGHT = 24

/** True for a source that is fetched (npm, git), false for a folder on this machine. */
export const isRemoteSource = (source: string) => REMOTE_SOURCE.test(source.trim())

/** The folders that continue what was typed (local sources only), through the same path completion `/cd` uses. */
function folderMatches(text: string, base: string | undefined): string[] {
  if (!text || isRemoteSource(text)) return []
  return pathMatches({ command: "profile-install", args: text, base }).map((match) => match.name.slice("profile-install ".length))
}

export function createPackagesPageState(): PackagesPageState {
  return { selected: 0 }
}

const clamp = (value: number, length: number) => Math.max(0, Math.min(value, length - 1))

function clampLine(line: Line, width: number): Line {
  const out: Line = []
  let used = 0
  for (const span of line) {
    const w = textWidth(span.text)
    if (used + w <= width) {
      out.push(span)
      used += w
      continue
    }
    const text = truncateEnd(span.text, width - used)
    if (text) out.push({ ...span, text })
    break
  }
  return out
}

/** Handles one raw key. Returns the same state object when nothing changed. */
export function packagesPageKey(state: PackagesPageState, key: string, packages: PackageInfo[], live?: ActivationLive, base?: string): { state: PackagesPageState; action: PackagesPageAction } {
  const activation = activationView(live)
  if (state.install) return installKey(state, state.install, key, base)
  if (state.trash) return trashKey(state, state.trash, key)
  if (state.config) return configKey(state, state.config, key)
  if (state.overrides) return overridesKey(state, state.overrides, key, activation)
  if (state.confirmAll) { const { confirmAll, ...rest } = state; return { state: rest, action: key === "y" ? { type: "disable-all" } : NONE } }
  if (key === "m" || key === "3") return { state, action: { type: "marketplace" } }
  if (key === "x" && packages.some((pkg) => pkg.enabled)) return { state: { ...state, confirmAll: true }, action: NONE }
  const selected = clamp(state.selected, packages.length)
  const target = packages[selected]
  const { confirm, ...withoutConfirm } = state
  if (confirm) {
    if ((key === "d" || key === "y") && target?.key === confirm.key) {
      if (!confirm.keys) return { state: withoutConfirm, action: { type: "remove", name: target.name, scope: target.source } }
      const chosen = packages.filter((pkg) => confirm.keys!.includes(pkg.key))
      const { marked: _cleared, ...rest } = withoutConfirm
      return { state: rest, action: chosen.length ? { type: "remove-many", targets: chosen.map((pkg) => ({ name: pkg.name, scope: pkg.source })) } : NONE }
    }
    return { state: withoutConfirm, action: NONE }
  }
  if (key === "\x1b" || key === "q") return { state, action: { type: "close" } }
  if (key === "r") return { state, action: { type: "reload" } }
  if (key === "?") { const { keys, ...rest } = state; return { state: keys ? rest : { ...rest, keys: true }, action: NONE } }
  if (key === "[" || key === "]") return { state: { ...state, scroll: Math.max(0, (state.scroll ?? 0) + (key === "]" ? 4 : -4)) }, action: NONE }
  const move = (index: number) => {
    const next = clamp(index, packages.length)
    return next === state.selected ? { state, action: NONE } : { state: { ...state, selected: next, scroll: 0 }, action: NONE }
  }
  if (UP.has(key)) return move(selected - 1)
  if (DOWN.has(key)) return move(selected + 1)
  if (key === "p") return { state, action: { type: "precedence" } }
  if (key === "i") return { state: { ...state, install: { text: "", scope: "user", step: "source", matches: [], selected: 0 } }, action: NONE }
  if (key === "t") return { state: { ...state, trash: { selected: 0 } }, action: { type: "trash" } }
  if (key === "z") return state.undo?.length ? { state, action: { type: "undo" } } : { state, action: NONE }
  if (!target) return { state, action: NONE }
  if (key === " " || key === "e") return { state, action: { type: "enable", key: target.key, enabled: !target.enabled } }
  if (key === "u") return updateKey(state, selected, target)
  if (key === "v") {
    const marked = state.marked ?? []
    return { state: { ...state, selected, marked: marked.includes(target.key) ? marked.filter((entry) => entry !== target.key) : [...marked, target.key] }, action: NONE }
  }
  if (key === "c") return { state: { ...state, selected, config: { key: target.key, selected: 0 } }, action: { type: "config", key: target.key } }
  if (key === "o" || key === "1") return { state: { ...state, selected, overrides: { key: target.key, selected: 0 } }, action: NONE }
  if (key === "d") {
    const marked = (state.marked ?? []).filter((entry) => packages.some((pkg) => pkg.key === entry))
    return { state: { ...state, selected, confirm: marked.length > 1 || marked.length === 1 && marked[0] !== target.key ? { key: target.key, keys: marked } : { key: target.key } }, action: NONE }
  }
  return { state, action: NONE }
}

/** `u`: opens the install step on the profile's own source, checked at once; a profile with no recorded source asks for one. */
export function updateKey(state: PackagesPageState, selected: number, target: PackageInfo | undefined): { state: PackagesPageState; action: PackagesPageAction } {
  if (!target) return { state, action: NONE }
  const source = target.install?.source ?? ""
  const install: PackagesInstallState = { text: source, scope: target.source, step: source ? "checking" : "source", matches: [], selected: 0, updating: { name: target.name, from: target.manifest?.version }, ...(source ? {} : { error: `${target.key} has no recorded source. Type the folder, npm: or git source of the newer version.` }) }
  return { state: { ...state, selected, install }, action: source ? { type: "install-check", source, scope: target.source } : NONE }
}

function installKey(state: PackagesPageState, install: PackagesInstallState, key: string, base: string | undefined): { state: PackagesPageState; action: PackagesPageAction } {
  const set = (patch: Partial<PackagesInstallState>): { state: PackagesPageState; action: PackagesPageAction } => ({ state: { ...state, install: { ...install, ...patch } }, action: NONE })
  const close = () => { const { install: _closed, ...rest } = state; return { state: rest, action: NONE } }
  if (install.step === "checking" || install.step === "installing") return key === "\x1b" ? close() : { state, action: NONE }
  if (install.step === "preview") {
    if (key === "\x1b" || key === "b") { const { preview: _gone, ...rest } = install; return { state: { ...state, install: { ...rest, step: "source" } }, action: NONE } }
    const preview = install.preview
    if ((key === "\r" || key === "y") && preview && !preview.errors.length) return { state: { ...state, install: { ...install, step: "installing" } }, action: { type: "install", source: install.text.trim(), scope: install.scope, replace: preview.replaces === true || !!install.updating } }
    return { state, action: NONE }
  }
  const edit = (text: string) => set({ text, matches: folderMatches(text, base), selected: 0, error: "" })
  if (key === "\x1b") return close()
  if (key === "\r") return install.text.trim() ? { state: { ...state, install: { ...install, step: "checking", error: "" } }, action: { type: "install-check", source: install.text.trim(), scope: install.scope } } : { state, action: NONE }
  if (key === "\t") return install.matches.length ? edit(install.matches[clamp(install.selected, install.matches.length)]!) : { state, action: NONE }
  if (UP.has(key) && key !== "k") return set({ selected: clamp(install.selected - 1, install.matches.length) })
  if (DOWN.has(key) && key !== "j") return set({ selected: clamp(install.selected + 1, install.matches.length) })
  if (key === "\x7f" || key === "\b") return edit([...install.text].slice(0, -1).join(""))
  if (key === "\x15") return edit("")
  if (!/[\x00-\x1f\x7f]/.test(key)) return edit((install.text + key).slice(0, 2048))
  return { state, action: NONE }
}

function trashKey(state: PackagesPageState, trash: PackagesTrashState, key: string): { state: PackagesPageState; action: PackagesPageAction } {
  const rows = trash.rows ?? []
  const selected = clamp(trash.selected, rows.length)
  const move = (index: number) => ({ state: { ...state, trash: { ...trash, selected: clamp(index, rows.length) } }, action: NONE })
  if (key === "\x1b" || key === "q" || key === "t") { const { trash: _closed, ...rest } = state; return { state: rest, action: NONE } }
  if (UP.has(key)) return move(selected - 1)
  if (DOWN.has(key)) return move(selected + 1)
  const target = rows[selected]
  if (target && (key === "\r" || key === "r" || key === " ")) return { state, action: { type: "restore", name: target.name, scope: target.scope, ...(rows.slice(0, selected).some((row) => row.name === target.name && row.scope === target.scope) ? { removedAt: target.removedAt } : {}) } }
  return { state, action: NONE }
}

function trashRows(trash: PackagesTrashState, width: number, capacity: number): Line[] {
  const rows = trash.rows
  if (!rows) return [[{ text: "reading the Trash…", fg: "muted" }]]
  if (!rows.length) return [[{ text: "The Trash is empty. A removed profile waits here for 30 days.", fg: "muted" }]]
  const selected = clamp(trash.selected, rows.length)
  const offset = Math.max(0, selected - capacity + 1)
  return rows.slice(offset, offset + capacity).map((row, i): Line => {
    const here = offset + i === selected
    const left = `${row.scope}:${row.name}${row.version ? ` ${row.version}` : ""}`
    const days = `${plural(row.daysLeft, "day")} left`
    const room = Math.max(1, width - 2 - days.length - 1)
    return clampLine([here ? { text: "› ", fg: "primary", bold: true } : { text: "  " }, { text: truncateEnd(left, room).padEnd(room), fg: here ? "primary" : "text", bold: here }, { text: ` ${days}`, fg: row.daysLeft <= 3 ? "warning" : "muted" }], width)
  })
}

function trashDetail(trash: PackagesTrashState, width: number): Line[] {
  const row = trash.rows?.[clamp(trash.selected, trash.rows.length)]
  if (!row) return []
  const lines: Line[] = [clampLine([{ text: `${row.scope}:${row.name}`, fg: "text", bold: true }, ...(row.version ? [{ text: ` · ${row.version}`, fg: "muted" as const }] : [])], width)]
  if (row.description) lines.push(...wrapped(row.description, width, MAX_DESCRIPTION_LINES, "", "body"))
  lines.push(...wrapped(`Removed ${new Date(row.removedAt).toISOString().slice(0, 10)}. Enter puts it back; it stays off until you turn it on.`, width, 4, "", "muted"))
  return lines
}

/** The rows of the activation that belong to one profile, in the order the overrides list draws them (by group). */
export function overrideRows(activation: PackagesActivationView | undefined, key: string): ActivationRowView[] {
  return sortOverrides((activation?.rows ?? []).filter((row) => row.package === key))
}

const keptName = (row: ActivationRowView) => row.part === "keybinding" ? `keybindings:${row.key}` : row.key

function overridesKey(state: PackagesPageState, overrides: PackagesOverridesState, key: string, activation: PackagesActivationView | undefined): { state: PackagesPageState; action: PackagesPageAction } {
  const rows = overrideRows(activation, overrides.key)
  const selected = clamp(overrides.selected, rows.length)
  const move = (index: number) => ({ state: { ...state, overrides: { ...overrides, selected: clamp(index, rows.length) } }, action: NONE })
  if (key === "\x1b" || key === "q" || key === "2") { const { overrides: _closed, ...rest } = state; return { state: rest, action: NONE } }
  if (key === "3") { const { overrides: _closed, ...rest } = state; return { state: rest, action: { type: "marketplace" } } }
  // `k` keeps here (the header says so), so it is not the vim "up" it is on the list.
  const target = rows[selected]
  if (key === "k" || key === " " || key === "\r") return target && keepable(target) ? { state, action: { type: "keep", key: keptName(target), on: !target.kept } } : { state, action: NONE }
  if (UP.has(key)) return move(selected - 1)
  if (DOWN.has(key)) return move(selected + 1)
  if (key === "d") { const { overrides: _closed, ...rest } = state; return { state: rest, action: { type: "enable", key: overrides.key, enabled: false } } }
  return { state, action: NONE }
}

function overridesRows(key: string, activation: PackagesActivationView | undefined, selected: number, width: number, capacity: number): Line[] {
  const rows = overrideRows(activation, key)
  const waiting = activation?.waiting.find((entry) => entry.package === key)
  const head: Line[] = waiting ? [clampLine([{ text: `look inactive: ${waiting.owner} owns it. Enabling ${key} again asks to switch.`, fg: "warning" }], width)] : []
  if (!rows.length && !waiting) return [[{ text: "this profile overrides nothing right now", fg: "muted" }]]
  if (!rows.length) return head
  return overrideListRows({ rows, selected: clamp(selected, rows.length), width, capacity, head: head.length ? [...head, []] : [] })
}

function configKey(state: PackagesPageState, config: PackagesConfigState, key: string): { state: PackagesPageState; action: PackagesPageAction } {
  const resources = config.resources ?? []
  const selected = clamp(config.selected, resources.length)
  const move = (index: number) => ({ state: { ...state, config: { ...config, selected: clamp(index, resources.length) } }, action: NONE })
  if (key === "\x1b" || key === "q") { const { config: _closed, ...rest } = state; return { state: rest, action: NONE } }
  if (UP.has(key)) return move(selected - 1)
  if (DOWN.has(key)) return move(selected + 1)
  const target = resources[selected]
  if (target && (key === " " || key === "e" || key === "\r")) return { state, action: { type: "resource", key: config.key, resource: target.id, enabled: !target.enabled } }
  return { state, action: NONE }
}

function configRows(config: PackagesConfigState, width: number, capacity: number): Line[] {
  const resources = config.resources
  if (!resources) return [[{ text: "loading resources…", fg: "muted" }]]
  if (!resources.length) return [[{ text: "this profile ships no switchable resources", fg: "muted" }]]
  const selected = clamp(config.selected, resources.length)
  const offset = Math.max(0, selected - capacity + 1)
  return resources.slice(offset, offset + capacity).map((resource, i): Line => clampLine([
    offset + i === selected ? { text: "› ", fg: "primary", bold: true } : { text: "  " },
    { text: "● ", fg: resource.enabled ? "success" : "muted" },
    { text: truncateEnd(resource.id, Math.max(1, width - 12)), fg: offset + i === selected ? "primary" : "text", bold: offset + i === selected },
    { text: ` ${(resource.enabled ? "on" : "off").padStart(3)}`, fg: resource.enabled ? "success" : "muted" },
  ], width))
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`

/** "2 tools, 1 skill, 3 commands, 1 theme, mcp"; zero counts are omitted. */
export function describeContents(contents: PackageInfo["contents"]): string {
  const parts = [
    contents.tools ? plural(contents.tools, "tool") : "",
    contents.skills ? plural(contents.skills, "skill") : "",
    contents.commands ? plural(contents.commands, "command") : "",
    contents.themes ? plural(contents.themes, "theme") : "",
    contents.mcp ? "mcp" : "",
    contents.agents ? plural(contents.agents, "agent") : "",
    contents.extensions ? plural(contents.extensions, "extension") : "",
  ].filter(Boolean)
  return parts.length ? parts.join(", ") : "—"
}

function stateOf(pkg: PackageInfo): { label: string; fg: ColorName } {
  if (pkg.problem) return { label: "problem", fg: "error" }
  return pkg.enabled ? { label: "on", fg: "success" } : { label: "off", fg: "muted" }
}

function summaryOf(packages: PackageInfo[]): string {
  if (packages.length === 0) return "no profiles"
  const off = packages.filter((pkg) => !pkg.enabled).length
  const problems = packages.filter((pkg) => pkg.problem).length
  return [plural(packages.length, "profile"), off ? `${off} off` : "", problems ? plural(problems, "problem") : ""].filter(Boolean).join(" · ")
}

function installedText(installedAt: number, now: number | undefined): string {
  const date = new Date(installedAt)
  const two = (value: number) => String(value).padStart(2, "0")
  const stamp = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`
  if (now === undefined) return stamp
  const ago = relativeTime(now, installedAt)
  return `${stamp} · ${ago === "now" ? "just now" : `${ago} ago`}`
}

type Widths = { key: number; version: number }

function packageRow(input: { pkg: PackageInfo; selected: boolean; marked: boolean; width: number; widths: Widths; glyphs: Glyphs }): Line {
  const { pkg, selected, marked, width, widths, glyphs } = input
  const state = stateOf(pkg)
  const room = Math.max(0, width - 4 - STATE_WIDTH - 1)
  const keyWidth = Math.max(1, Math.min(widths.key, room))
  let rest = room - keyWidth
  const versionCol = widths.version > 0 && rest >= widths.version + 1 ? widths.version + 1 : 0
  rest -= versionCol
  const addsWidth = rest - 1
  const version = pkg.manifest?.version ?? ""
  const line: Line = [
    selected ? { text: `${marked ? "+" : glyphs.user}${marked ? glyphs.user : " "}`, fg: "primary", bold: true } : marked ? { text: "+ ", fg: "warning", bold: true } : { text: "  " },
    { text: "● ", fg: state.fg },
    { text: truncateEnd(pkg.key, keyWidth).padEnd(keyWidth), fg: selected ? "primary" : "text", bold: selected },
  ]
  if (versionCol) line.push({ text: ` ${truncateEnd(version, widths.version).padEnd(widths.version)}`, fg: "muted" })
  if (addsWidth >= 8) line.push({ text: ` ${truncateEnd(describeContents(pkg.contents), addsWidth).padEnd(addsWidth)}`, fg: "muted" })
  else line.push({ text: " ".repeat(Math.max(0, rest)) })
  line.push({ text: ` ${state.label.padStart(STATE_WIDTH)}`, fg: state.fg })
  return clampLine(line, width)
}

function wrapped(text: string, width: number, max: number, indent: string, fg: ColorName): Line[] {
  const lines = wrap(text.replace(/\s+/g, " ").trim(), Math.max(1, width - indent.length))
  return lines.slice(0, max).map((line, i): Line => [{ text: indent }, { text: i === max - 1 && lines.length > max ? truncateEnd(`${line} …`, width - indent.length) : line, fg }])
}

function detailRows(pkg: PackageInfo, width: number, now: number | undefined, activation?: PackagesActivationView): Line[] {
  const state = stateOf(pkg)
  const kv = (label: string, value: string, options: { fg?: ColorName; middle?: boolean } = {}): Line => {
    const room = Math.max(1, width - LABEL_WIDTH)
    return clampLine([{ text: label.padEnd(LABEL_WIDTH), fg: "muted" }, { text: options.middle ? shortenMiddle(value, room) : truncateEnd(value, room), fg: options.fg ?? "body" }], width)
  }
  const manifest = pkg.manifest
  const title: Line = [{ text: truncateEnd(pkg.key, Math.max(1, width - 12)), fg: "text", bold: true }]
  if (manifest) title.push({ text: ` · ${manifest.version}`, fg: "muted" })
  title.push({ text: ` · ${state.label}`, fg: state.fg })
  const rows: Line[] = [clampLine(title, width)]
  if (pkg.problem) rows.push(...wrapped(pkg.problem, width, Number.MAX_SAFE_INTEGER, "", "error"))
  if (manifest?.description) rows.push(...wrapped(manifest.description, width, MAX_DESCRIPTION_LINES, "", "body"))
  if (manifest?.author) rows.push(kv("author", manifest.author))
  if (manifest?.homepage) rows.push(kv("homepage", manifest.homepage, { fg: "link", middle: true }))
  if (manifest?.license) rows.push(kv("license", manifest.license))
  const adds = wrap(describeContents(pkg.contents), Math.max(1, width - LABEL_WIDTH)).slice(0, 2)
  adds.forEach((text, i) => rows.push(clampLine([{ text: (i === 0 ? "adds" : "").padEnd(LABEL_WIDTH), fg: "muted" }, { text, fg: "body" }], width)))
  const own = overrideRows(activation, pkg.key)
  const waiting = activation?.waiting.find((entry) => entry.package === pkg.key)
  if (own.length) rows.push(kv("overrides", `${own.filter((row) => !row.kept).length} active${own.some((row) => row.kept) ? `, ${own.filter((row) => row.kept).length} yours` : ""} · o lists them`, { fg: "primary" }))
  if (waiting) rows.push(kv("look", `waiting: ${waiting.owner} owns it`, { fg: "warning" }))
  rows.push(kv("context", pkg.contextCost ? `idle ~${pkg.contextCost.idleTokens} tokens` : "unknown"))
  if (pkg.contextCost) rows.push(kv("on-demand", `~${pkg.contextCost.onDemandTokens} tokens (total)`))
  if (pkg.install) {
    rows.push(kv("source", pkg.install.source, { middle: true }))
    if (pkg.install.commit) rows.push(kv("commit", pkg.install.commit.slice(0, 7)))
    if (pkg.install.integrity) rows.push(kv("digest", pkg.install.integrity.slice(0, 20)))
    if (pkg.install.pinned) rows.push(kv("pinned", "yes"))
    rows.push(kv("installed", installedText(pkg.install.installedAt, now)))
  }
  rows.push(kv("folder", pkg.dir, { fg: "muted", middle: true }))
  return rows
}

/** The `?` section: every key of the list and what it does, one per row, the meanings in one column. */
function keysRows(width: number): Line[] {
  const keyWidth = Math.max(...PAGE_KEYS.map(([key]) => textWidth(key))) + 2
  return PAGE_KEYS.map(([key, meaning]) => clampLine([{ text: key.padEnd(keyWidth), fg: "text", bold: true }, { text: meaning, fg: "muted" }], width))
}

const CARET: Line = [{ text: "▏", fg: "primary" }]

function installRows(install: PackagesInstallState, width: number, capacity: number): Line[] {
  const rows: Line[] = []
  const text = install.text
  const typing = install.step === "source"
  rows.push(clampLine([{ text: "source  ", fg: "muted" }, ...(text ? [{ text: truncateEnd(text, Math.max(1, width - 10)), fg: "text" as const, bold: true }] : []), ...(typing ? CARET : []), ...(text || !typing ? [] : [{ text: "folder, npm:, github: or git:", fg: "muted" as const }])], width))
  if (typing) {
    rows.push([])
    rows.push(...wrapped(SOURCE_FORMS, width, 3, "", "muted"))
    if (install.error) rows.push([], ...wrapped(install.error, width, 6, "", "error"))
    if (install.matches.length) {
      rows.push([])
      const shown = Math.max(1, capacity - rows.length)
      const offset = Math.max(0, install.selected - shown + 1)
      install.matches.slice(offset, offset + shown).forEach((match, i) => rows.push(clampLine([offset + i === install.selected ? { text: "› ", fg: "primary", bold: true } : { text: "  " }, { text: shortenMiddle(match, Math.max(1, width - 2)), fg: offset + i === install.selected ? "primary" : "text" }], width)))
    }
    return rows
  }
  rows.push([])
  if (install.step === "checking") return [...rows, [{ text: "checking…", fg: "muted" }]]
  if (install.step === "installing") return [...rows, [{ text: "installing…", fg: "muted" }]]
  const preview = install.preview
  if (!preview) return rows
  const versionText = preview.version ? preview.from && preview.from !== preview.version ? ` · ${preview.from} → ${preview.version}` : preview.from ? ` · ${preview.version} (same version)` : ` · ${preview.version}` : ""
  if (preview.name) rows.push(clampLine([{ text: preview.name, fg: "text", bold: true }, { text: versionText, fg: "muted" }], width))
  if (preview.description) rows.push(...wrapped(preview.description, width, MAX_DESCRIPTION_LINES, "", "body"))
  if (preview.contents) rows.push(clampLine([{ text: "adds".padEnd(LABEL_WIDTH), fg: "muted" }, { text: truncateEnd(describeContents(preview.contents), Math.max(1, width - LABEL_WIDTH)), fg: "body" }], width))
  if (preview.note) rows.push(...wrapped(preview.note, width, 4, "", "muted"))
  if (preview.replaces || install.updating) rows.push(...wrapped(`${install.updating ? "enter updates it" : "already installed: enter replaces it"} (the old copy goes to the Trash for 30 days)`, width, 3, "", install.updating ? "muted" : "warning"))
  for (const problem of preview.errors) rows.push(...wrapped(`cannot install: ${problem}`, width, 4, "", "error"))
  for (const warning of preview.warnings) rows.push(...wrapped(`note: ${warning}`, width, 3, "", "warning"))
  return rows
}

function emptyRows(width: number): Line[] {
  const text = textWidth(EMPTY) <= width ? [EMPTY] : wrap(EMPTY, width)
  return text.map((line): Line => clampLine([{ text: line, fg: "muted" }], width))
}

/** Renders exactly `height` lines of at most `width` cells. `report` is undefined until the first load answers. */
export function renderPackagesPage(input: { report: PackagesReport | undefined; error?: string | undefined; state: PackagesPageState; width: number; height: number; now?: number; glyphs?: Glyphs; activation?: ActivationLive | undefined }): Line[] {
  const { report, state, width, height, now } = input
  const activation = activationView(input.activation)
  const glyphs = input.glyphs ?? defaultGlyphs()
  const packages = report?.packages ?? []
  const selected = clamp(state.selected, packages.length)
  const room = Math.max(0, height - 2)
  if (state.config) {
    const config = state.config
    const off = config.resources?.filter((resource) => !resource.enabled).length ?? 0
    const panel = { title: `Resources · ${config.key}`, active: true, weight: 1, body: (w: number): Line[] => configRows(config, w, Math.max(1, room - 4)) }
    return pickerFrame(`Profiles · ${config.key}`, CONFIG_HINTS, width, height, panelGrid({ width, rows: [[panel]], heights: [room], compact: false, padding: true, maxColumns: 1 }), input.error ? `Error · ${input.error}` : config.resources ? `${plural(config.resources.length, "resource")}${off ? ` · ${off} off` : ""}` : "")
  }
  if (state.trash) {
    const trash = state.trash
    const list = { title: "Trash", active: true, weight: 3, body: (w: number): Line[] => trashRows(trash, w, Math.max(1, room - 4)) }
    const detail = { title: "Removed profile", weight: 4, body: (w: number): Line[] => trashDetail(trash, w) }
    const body = panelGrid({ width, rows: isWide(width) && height >= WIDE_HEIGHT ? [[list, detail]] : [[list]], heights: [room], compact: false, padding: true, maxColumns: isWide(width) && height >= WIDE_HEIGHT ? 2 : 1 })
    return pickerFrame("Profiles · Trash", TRASH_HINTS, width, height, body, input.error ? `Error · ${input.error}` : trash.rows ? plural(trash.rows.length, "removed profile") : "")
  }
  if (state.install) {
    const install = state.install
    const panel = { title: install.updating ? `Update ${install.updating.name}` : "Install a profile", active: true, weight: 1, body: (w: number): Line[] => installRows(install, w, Math.max(1, room - 4)) }
    const hints = install.step === "preview" ? (install.preview?.errors.length ? "esc edit the source" : INSTALL_PREVIEW_HINTS) : install.step === "source" ? INSTALL_HINTS : INSTALL_BUSY_HINTS
    return pickerFrame("Profiles · install", hints, width, height, panelGrid({ width, rows: [[panel]], heights: [room], compact: false, padding: true, maxColumns: 1 }), input.error ? `Error · ${input.error}` : "")
  }
  const split = isWide(width) && height >= WIDE_HEIGHT
  if (state.overrides) {
    const overrides = state.overrides
    const rows = overrideRows(activation, overrides.key)
    const at = clamp(overrides.selected, rows.length)
    // Beside the list when wide, under it otherwise, as the profile list places its detail.
    // Stacked, the detail is as tall as its lines (plus border and padding), up to half the body.
    const below = Math.min(Math.floor(room / 2), Math.max(7, overrideDetailRows({ row: rows[at], count: rows.length, width: width - 4 }).length + 4))
    const listHeight = split ? room : Math.max(0, room - below - 1)
    const list = { title: `Overrides · ${overrides.key}`, active: true, weight: 1, body: (w: number): Line[] => overridesRows(overrides.key, activation, at, w, Math.max(1, listHeight - 4)) }
    const detail = { title: "Override", weight: 1, body: (w: number): Line[] => overrideDetailRows({ row: rows[at], count: rows.length, width: w }) }
    const body = rows.length
      ? panelGrid({ width, rows: split ? [[list, detail]] : [[list], [detail]], heights: split ? [room] : [listHeight, below], compact: false, padding: true, maxColumns: split ? 2 : 1 })
      : panelGrid({ width, rows: [[list]], heights: [room], compact: false, padding: true, maxColumns: 1 })
    const kept = rows.filter((row) => row.kept).length
    if (input.error) return pickerFrame(`Profiles · ${overrides.key}`, OVERRIDES_HINTS, width, height, body, `Error · ${input.error}`)
    return withTabs(pickerFrame(`Profiles · ${overrides.key}`, OVERRIDES_HINTS, width, height, body), 0, `${plural(rows.length, "override")}${kept ? ` · ${kept} kept yours` : ""}`, width)
  }
  const confirming = !!state.confirm
  const notice = state.confirmAll ? "Deselect all profiles? y confirms · any key cancels" : input.error || (confirming ? state.confirm?.keys ? `move ${plural(state.confirm.keys.length, "profile")} to the Trash (30 days)? d or y confirms · any key cancels` : `remove ${packages[selected]?.key}? d or y confirms · any key cancels` : "")
  const marks = (state.marked ?? []).filter((key) => packages.some((pkg) => pkg.key === key)).length
  const summary = notice ? `${state.confirmAll ? "Confirm deselect all" : confirming ? "Confirm remove" : "Error"} · ${notice}` : report ? `${summaryOf(packages)}${marks ? ` · ${marks} marked` : ""}${state.undo?.length ? " · z undoes the removal" : ""}` : ""
  const hints = state.confirmAll ? "y deselect all · esc cancel" : confirming ? CONFIRM_HINTS : state.keys ? KEYS_HINTS : HINTS
  const list = { title: "Installed", active: true, weight: 3, body: (w: number): Line[] => {
    if (!report) return [[{ text: input.error || "loading profiles…", fg: input.error ? "error" : "muted" }]]
    if (!packages.length) return emptyRows(w)
    const widths: Widths = { key: Math.max(4, Math.min(30, Math.floor(w * 0.4), Math.max(...packages.map((pkg) => textWidth(pkg.key))))), version: Math.min(12, Math.max(...packages.map((pkg) => textWidth(pkg.manifest?.version ?? "")))) }
    const capacity = Math.max(1, (split ? room : Math.floor((room - 1) * 0.4)) - 4)
    const offset = Math.max(0, selected - capacity + 1)
    return packages.slice(offset, offset + capacity).map((pkg, i) => packageRow({ pkg, selected: offset + i === selected, marked: !!state.marked?.includes(pkg.key), width: w, widths, glyphs }))
  } }
  const detail = state.keys
    ? { title: "Keys", weight: 4, scroll: state.scroll ?? 0, body: (w: number): Line[] => keysRows(w) }
    : { title: "Profile", weight: 4, scroll: state.scroll ?? 0, body: (w: number): Line[] => packages[selected] ? detailRows(packages[selected]!, w, now, activation) : [] }
  const top = Math.max(6, Math.floor((room - 1) * 0.4))
  const body = panelGrid({ width, rows: split ? [[list, detail]] : [[list], [detail]], heights: split ? [room] : [top, Math.max(0, room - top - 1)], compact: false, padding: true, maxColumns: split ? 2 : 1 })
  // A question or an error takes the whole row while it is there; the tabs come back after it.
  if (notice) return pickerFrame(`Profiles${report ? ` · ${report.directory}` : ""}`, hints, width, height, body, summary)
  return withTabs(pickerFrame(`Profiles${report ? ` · ${report.directory}` : ""}`, hints, width, height, body), 1, summary, width)
}

/** Row two: the profile tabs (What it takes over | Installed | Marketplace) with the page's summary after them. */
function withTabs(frame: Line[], active: number, summary: string, width: number): Line[] {
  if (frame.length > 1) frame[1] = profileTabsRow({ active, right: summary, width })
  return frame
}
