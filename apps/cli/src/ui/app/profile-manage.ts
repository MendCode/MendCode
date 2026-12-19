import { homedir } from "node:os"
import path from "node:path"
import { statSync } from "node:fs"
import type { PackageInfo, PackagesReport } from "@mendcode/protocol"
import type { AppContext } from "./context"
import { isRemoteSource, updateKey, type InstallPreview, type PackagesInstallState, type PackagesPageAction, type RemovedProfile, type TrashRow } from "../../view/packages-page"

/**
 * What /profiles does beyond listing: install and update (a source is read and checked before anything is kept), remove (several at
 * once, to the Trash, with undo), and the Trash (list, restore). The sources are the ones `mendcode profile install` takes: a folder,
 * npm:, github:, git:. The page's keys live in view/packages-page.ts; this file runs their actions and loads on the first one.
 */
type Action = PackagesPageAction
type Scope = PackageInfo["source"]

const DAY_MS = 24 * 60 * 60 * 1000
const plainError = (message: string) => message.replace(/^\[[A-Z_]+\]:\s*/, "").trim() || "that did not finish"
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`

/** A typed folder as an absolute path: `~` is home, a relative path starts at the project. */
export function folderOf(source: string, directory: string): string {
  const trimmed = source.trim()
  return path.resolve(directory || process.cwd(), trimmed === "~" || trimmed.startsWith("~/") ? path.join(homedir(), trimmed.slice(1)) : trimmed)
}

/** What a source holds, without installing it. A folder on this machine is read and checked; npm and git are fetched only on install. */
export async function previewSource(input: { source: string; scope: Scope; directory: string; version: string | undefined; installed: ReadonlyArray<PackageInfo>; remote: boolean; updating?: { name: string; from: string | undefined } | undefined }): Promise<InstallPreview> {
  const { source, updating } = input
  const here = (name: string) => input.installed.find((pkg) => pkg.name === name && pkg.source === input.scope)
  const fetched = "This source is fetched when you install. The same checks run on it first, and nothing is kept if one fails."
  const base = { source, errors: [] as string[], warnings: [] as string[] }
  if (isRemoteSource(source) || input.remote) {
    const note = isRemoteSource(source) ? fetched : "This terminal is connected to another machine: the folder is read there when you install."
    return { ...base, note: updating ? `${note} Installed now: ${updating.from ?? "unknown version"}; edit the source to name a newer version or ref.` : note, ...(updating ? { replaces: true, ...(updating.from ? { from: updating.from } : {}) } : {}) }
  }
  const folder = folderOf(source, input.directory)
  const found = statSync(folder, { throwIfNoEntry: false })
  if (!found) return { ...base, errors: [`There is no folder at ${folder}.`] }
  if (!found.isDirectory()) return { ...base, errors: ["That is a file. A profile is a folder that holds mendcode-profile.json: pick the folder, or use npm:, github: or git:."] }
  const [{ checkPackage }, { readManifest, packageContents }, { EXTENSION_API_VERSION }] = await Promise.all([
    import("../../../../../packages/packages/src/check"),
    import("../../../../../packages/packages/src/manifest"),
    import("@mendcode/extension-api"),
  ])
  const checked = checkPackage({ dir: folder, host: { ...(input.version ? { appVersion: input.version } : {}), apiVersion: EXTENSION_API_VERSION } })
  const read = readManifest(folder)
  if ("problem" in read) return { ...base, errors: [checked.errors[0] ?? read.problem] }
  const { manifest } = read
  const installed = here(manifest.name)
  const errors = [...checked.errors, ...(updating && manifest.name !== updating.name ? [`This folder is ${manifest.name}, not ${updating.name}. Use i to install it as a new profile.`] : [])]
  return {
    ...base,
    name: manifest.name,
    version: manifest.version,
    ...(installed?.manifest?.version ? { from: installed.manifest.version } : {}),
    ...(manifest.description ? { description: manifest.description } : {}),
    contents: packageContents(folder),
    replaces: !!installed,
    errors,
    warnings: checked.warnings,
  }
}

let installRuns = 0

/** The install step's two actions: the check (a preview) and the install itself, which is also the update. */
async function runInstall(ctx: AppContext, action: Extract<Action, { type: "install-check" | "install" }>): Promise<void> {
  const { state, input } = ctx
  const directory = input.directory ?? ""
  const local = !input.remote && !!input.dataDir
  const run = ++installRuns
  if (state.packagesState.install) state.packagesState = { ...state.packagesState, install: { ...state.packagesState.install, run } }
  const current = (): PackagesInstallState | undefined => state.page === "packages" && state.packagesState.install?.run === run && state.packagesState.install.text.trim() === action.source ? state.packagesState.install : undefined
  const update = (patch: Partial<PackagesInstallState>) => {
    const install = current()
    if (install) state.packagesState = { ...state.packagesState, install: { ...install, ...patch } }
    ctx.requestFrame()
  }
  if (action.type === "install-check") {
    const preview = await previewSource({ source: action.source, scope: action.scope, directory, version: input.version, installed: state.packagesReport?.packages ?? [], remote: !local, updating: current()?.updating })
    // A source that cannot be read at all goes back to typing with the reason; a profile that was read shows what it is and why not.
    if (current()?.step === "checking") update(preview.errors.length && !preview.name ? { step: "source", error: preview.errors[0]! } : { step: "preview", preview })
    return
  }
  const source = isRemoteSource(action.source) || !local ? action.source : folderOf(action.source, directory)
  const preview = current()?.preview
  const before = (state.packagesReport?.packages ?? []).find((pkg) => pkg.name === (preview?.name ?? current()?.updating?.name) && pkg.source === action.scope)?.manifest?.version
  const reply = await input.send({ type: "profiles.install", directory, source, scope: action.scope, ...(action.replace ? { replace: true } : {}) })
  if (!reply.ok) { update({ step: "source", error: plainError(reply.error.message) }); return }
  const report = reply.result as PackagesReport
  const name = preview?.name ?? current()?.updating?.name
  const now = report.packages.find((pkg) => pkg.name === name && pkg.source === action.scope)
  if (state.page === "packages") {
    // Closed with Escape and another step open since: that one stays, and so does the place in the list.
    const { install: open, ...rest } = state.packagesState
    const other = open && !current() ? open : undefined
    const at = name ? report.packages.findIndex((pkg) => pkg.name === name && pkg.source === action.scope) : -1
    state.packagesReport = report
    state.packagesError = ""
    state.packagesState = { ...rest, ...(other ? { install: other } : at >= 0 ? { selected: at, scroll: 0 } : {}) }
  }
  const after = now?.manifest?.version
  ctx.say(action.replace && before && after ? `${name} ${before === after ? `reinstalled ${after}` : `updated ${before} → ${after}`} (the old copy is in the Trash for 30 days)` : `${name ?? "profile"} installed and on`, "success")
  ctx.requestFrame()
}

const REMOVED = "moved to Trash (30 days) · z undoes"

/** Moves the chosen profiles to the Trash one by one; the last answer is the fresh list. `z` takes the whole removal back. */
async function removeProfiles(ctx: AppContext, targets: Array<{ name: string; scope: Scope }>): Promise<void> {
  const { state, input } = ctx
  const directory = input.directory ?? ""
  const before = state.packagesReport?.packages ?? []
  const removed: RemovedProfile[] = []
  let report: PackagesReport | undefined
  let failed = ""
  for (const target of targets) {
    const reply = await input.send({ type: "profiles.remove", directory, name: target.name, scope: target.scope })
    if (!reply.ok) { failed = `${target.scope}:${target.name} was not removed: ${plainError(reply.error.message)}`; break }
    report = reply.result as PackagesReport
    removed.push({ name: target.name, scope: target.scope, key: `${target.scope}:${target.name}`, wasOn: before.find((pkg) => pkg.name === target.name && pkg.source === target.scope)?.enabled ?? false })
  }
  state.packagesError = failed
  if (report) {
    const { marked: _gone, ...rest } = state.packagesState
    state.packagesReport = report
    state.packagesState = { ...rest, undo: removed, selected: Math.min(rest.selected, Math.max(0, report.packages.length - 1)) }
    ctx.say(`removed ${removed.length === 1 ? removed[0]!.key : plural(removed.length, "profile")} · ${REMOVED}`, "success")
  }
  ctx.requestFrame()
}

/** `z`: restores what the last removal moved to the Trash and turns back on what was on (a look another profile took stays off). */
async function undoRemoval(ctx: AppContext): Promise<void> {
  const { state, input } = ctx
  const directory = input.directory ?? ""
  const undo = state.packagesState.undo ?? []
  let report: PackagesReport | undefined
  const stayedOff: string[] = []
  const back: RemovedProfile[] = []
  const left: RemovedProfile[] = []
  let failed = ""
  for (const item of undo) {
    const restored = await input.send({ type: "profiles.restore", directory, name: item.name, scope: item.scope })
    // One that cannot come back (its name is taken again) holds no other back, and `z` tries it again.
    if (!restored.ok) { left.push(item); failed ||= `${item.key} is still in the Trash: ${plainError(restored.error.message)}`; continue }
    report = restored.result as PackagesReport
    back.push(item)
    if (!item.wasOn) continue
    const enabled = await input.send({ type: "profiles.enable", directory, key: item.key, enabled: true })
    if (enabled.ok) report = enabled.result as PackagesReport
    else stayedOff.push(item.key)
  }
  state.packagesError = failed
  if (report) {
    const { undo: _used, ...rest } = state.packagesState
    state.packagesReport = report
    state.packagesState = { ...rest, ...(left.length ? { undo: left } : {}) }
    ctx.say(`${back.length === 1 ? back[0]!.key : plural(back.length, "profile")} back from the Trash${stayedOff.length ? ` · ${stayedOff.join(", ")} stays off: turn it on with space` : ""}`, "success")
  }
  ctx.requestFrame()
}

/** The removed profiles of this machine, newest first, with the days left to restore each. Read from the Trash folders themselves. */
export async function readTrash(ctx: AppContext): Promise<TrashRow[]> {
  const { input } = ctx
  if (input.remote || !input.dataDir) return []
  const [{ listTrash, TRASH_RETENTION_MS }, { readManifest }, { scopeBase }] = await Promise.all([
    import("../../../../../packages/packages/src/trash"),
    import("../../../../../packages/packages/src/manifest"),
    import("../../../../../packages/packages/src/layers"),
  ])
  const now = Date.now()
  return (["user", "project"] as const).flatMap((scope) => {
    if (scope === "project" && !input.directory) return []
    return listTrash({ base: scopeBase({ source: scope, userDir: input.dataDir!, directory: input.directory ?? "" }) }).flatMap((entry): TrashRow[] => {
      const daysLeft = Math.ceil((entry.at + TRASH_RETENTION_MS - now) / DAY_MS)
      if (daysLeft <= 0) return []
      const read = readManifest(entry.dir)
      const manifest = "manifest" in read ? read.manifest : undefined
      return [{ name: entry.label, scope, removedAt: entry.at, daysLeft, ...(manifest ? { version: manifest.version, description: manifest.description } : {}) }]
    })
  }).sort((a, b) => b.removedAt - a.removedAt)
}

async function openTrash(ctx: AppContext): Promise<void> {
  const { state, input } = ctx
  state.packagesState = { ...state.packagesState, trash: { selected: state.packagesState.trash?.selected ?? 0 } }
  if (input.remote || !input.dataDir) {
    state.packagesError = "The Trash is on the machine the daemon runs on. There: mendcode profile restore <name>"
    delete state.packagesState.trash
    ctx.requestFrame()
    return
  }
  state.packagesError = ""
  ctx.requestFrame()
  const rows = await readTrash(ctx)
  if (state.packagesState.trash) state.packagesState = { ...state.packagesState, trash: { selected: Math.min(state.packagesState.trash.selected, Math.max(0, rows.length - 1)), rows } }
  ctx.requestFrame()
}

async function restoreProfile(ctx: AppContext, target: { name: string; scope: Scope; removedAt?: number | undefined }): Promise<void> {
  const { state, input } = ctx
  const reply = await input.send({ type: "profiles.restore", directory: input.directory ?? "", name: target.name, scope: target.scope, ...(target.removedAt !== undefined ? { removedAt: target.removedAt } : {}) })
  if (!reply.ok) { state.packagesError = plainError(reply.error.message); ctx.requestFrame(); return }
  state.packagesReport = reply.result as PackagesReport
  state.packagesError = ""
  ctx.say(`${target.scope}:${target.name} restored · off until you turn it on`, "success")
  if (state.packagesState.trash) await openTrash(ctx)
  else ctx.requestFrame()
}

/** Runs one action of the page that needs the daemon or the disk. */
export async function runProfileAction(ctx: AppContext, action: Action): Promise<void> {
  switch (action.type) {
    case "install-check":
    case "install": return runInstall(ctx, action)
    case "remove": return removeProfiles(ctx, [{ name: action.name, scope: action.scope }])
    case "remove-many": return removeProfiles(ctx, action.targets)
    case "undo": return undoRemoval(ctx)
    case "trash": return openTrash(ctx)
    case "restore": return restoreProfile(ctx, action)
    default: return
  }
}

const USAGE = "usage: /profiles [install [source] | update [name] | remove <name...> | restore [name] | trash]"

/** `/profiles install|update|remove|restore|trash …`, after the page is open and its list is loaded. Every word ends in the page itself. */
export async function runProfilesWords(ctx: AppContext, words: string[]): Promise<void> {
  const { state } = ctx
  const [verb = "", ...rest] = words
  const packages = () => state.packagesReport?.packages ?? []
  const find = (word: string) => packages().find((pkg) => pkg.key === word || pkg.name === word)
  const missing = (word: string) => { state.packagesError = `No installed profile is called ${word}. /profiles lists them.`; ctx.requestFrame() }
  switch (verb.toLowerCase()) {
    case "install": {
      const source = rest.join(" ").trim()
      state.packagesState = { ...state.packagesState, install: { text: source, scope: "user", step: source ? "checking" : "source", matches: [], selected: 0 } }
      ctx.requestFrame()
      if (source) await runInstall(ctx, { type: "install-check", source, scope: "user" })
      return
    }
    case "update": {
      const target = rest[0] ? find(rest[0]) : packages()[Math.min(state.packagesState.selected, Math.max(0, packages().length - 1))]
      if (!target) return missing(rest[0] ?? "that")
      const result = updateKey(state.packagesState, packages().indexOf(target), target)
      state.packagesState = result.state
      ctx.requestFrame()
      if (result.action.type === "install-check") await runInstall(ctx, result.action)
      return
    }
    case "remove": {
      if (!rest.length) { state.packagesError = "Name the profiles to remove: /profiles remove <name> [name...]"; ctx.requestFrame(); return }
      const found = rest.map(find)
      const unknown = rest.find((_, i) => !found[i])
      if (unknown) return missing(unknown)
      const targets = [...new Set(found as PackageInfo[])]
      state.packagesState = { ...state.packagesState, selected: packages().indexOf(targets[0]!), confirm: { key: targets[0]!.key, ...(targets.length > 1 ? { keys: targets.map((pkg) => pkg.key) } : {}) } }
      ctx.requestFrame()
      return
    }
    case "restore": {
      if (!rest[0]) return openTrash(ctx)
      const rows = await readTrash(ctx)
      const [scopeWord, nameWord] = rest[0].includes(":") ? rest[0].split(":") as [string, string] : [undefined, rest[0]]
      const row = rows.find((entry) => entry.name === nameWord && (!scopeWord || entry.scope === scopeWord))
      if (!row) { state.packagesError = `Nothing named ${rest[0]} is in the Trash. /profiles trash lists what is.`; ctx.requestFrame(); return }
      return restoreProfile(ctx, row)
    }
    case "trash": return openTrash(ctx)
    default:
      state.packagesError = USAGE
      ctx.requestFrame()
  }
}
