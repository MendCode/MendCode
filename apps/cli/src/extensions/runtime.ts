import { readFileSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { createRequire } from "node:module"
import { EXTENSION_API_VERSION, HOOK_TIMEOUT_MS } from "@mendcode/extension-api"
import { preflightModule } from "@mendcode/extension-api/preflight"
import type { Extension, MessageStyle, MessageRole, MessageData, MessageRenderer, MarkdownTransformer, PromptChrome, PromptRenderer, PromptContext, PendingComment, ExtensionWidget, ExtensionPage, ExtensionModal, SlotContext, SlotName, SlotRenderer, ToolRenderer, TuiActions, TuiExtensionAPI } from "@mendcode/extension-api"
import { FOOTER_ROWS_MAX, tuiProblems, type PrecedenceClaim, type PrecedenceSurface } from "@mendcode/protocol/wire"
import { activeTheme, type Line, type Span } from "../ui/theme"
import { clean, isThemeRole, themeLines } from "./sanitize"
import { createLists } from "./lists"
import { clip, fit } from "../view/deck"
import type { ExtensionFile, ExtensionSource } from "./discover"
import type { ToolView } from "./hooks"
import { toolMatch, type ToolArgs } from "./tool-args"
import { parseKeySpec, type ExtensionKey } from "./keybindings"
import { adaptRowPlugin } from "./plugin-adapter"
import { cleanOptionColors } from "../view/option-colors"
import { CUSTOM_SLOT_NAME, isViewSlot, VIEW_SLOT_NAMES, type ViewSlot } from "@mendcode/extension-api/views"
import { createViewRegistry, SIDEBAR_SECTION, type ViewRegistry } from "./views"
import type { CustomViews } from "../view/views"
import type { SessionStats, SidebarButtonModel, UsageSnapshot } from "@mendcode/extension-api"
import { computeSessionStats, EMPTY_USAGE } from "../view/session-stats"
import { NO_USAGE } from "../view/usage-snapshot"
import { originFile, registerFaultSink } from "./fault"

/** What `api.stats()` answers when the app gave the runtime no stats source (tests, a headless load). */
/** How long a reload waits for the disposers of the copy it replaces (a process an extension stops) before the new copy starts. */
export const DISPOSE_WAIT_MS = 2_000
const NO_STATS: SessionStats = computeSessionStats({ usage: EMPTY_USAGE })

/**
 * The terminal half of the extension contract: loads `tui(api)` of each module, keeps what it registers and draws it
 * safely. Loaded with a dynamic import, and only when extension files exist, so a terminal without extensions never
 * parses this module. Every call into extension code is wrapped: a slot, tool renderer, transform or page that throws
 * is disabled for the session and reported once; it never reaches the frame.
 */

export const SLOT_NAMES: ReadonlySet<string> = new Set<SlotName>([
  "header.replace", "footer.replace", "footer.left", "footer.right", "welcome.replace", "welcome.below", "prompt.above", "prompt.below", "prompt.replace", "working.replace", "working.after",
])
/** These slots take the place of what MendCode draws (the last extension that answers wins); the rest add to it. */
const REPLACE_SLOTS: ReadonlySet<string> = new Set<SlotName>(["header.replace", "footer.replace", "welcome.replace", "working.replace", "prompt.replace"])
/** Rows an extension's footer slot may return: the ceiling `footerRows` shares (the footer then cuts them to a quarter of the terminal's height). */
export const MAX_FOOTER_ROWS = FOOTER_ROWS_MAX
const MESSAGE_ROLES = new Set<string>(["user", "assistant", "tool", "meta"])

const COMMAND_NAME = /^[a-z0-9][a-z0-9:_-]*$/i
const PAGE_ID = /^[\w.:-]+$/
/** A renderer's output is cut to this many rows before it is fitted, so a runaway list costs nothing. */
const MAX_ROWS = 200
const GAP: Span = { text: "  " }
/** A module whose import never settles is given up on, so one extension cannot hold the whole load. */
const IMPORT_TIMEOUT_MS = 10_000

export type ExtensionProblem = { extension: string; message: string }
export type ExtensionConflictNote = { winner: string; loser: string; message: string }
/** What one extension registered in the terminal: slot names, key specs, `/commands`, page and modal ids, actions, tool renderers, markdown transforms. */
export type TerminalRegistration = { name: string; slots: string[]; keys: string[]; commands: string[]; pages: string[]; modals?: string[]; actions?: string[]; renderers: string[]; transforms: number }
export type LoadedExtension = { name: string; file: string; source: ExtensionSource; pkg?: string; tui: boolean; daemon: boolean; enabled?: boolean }

type Owned = { owner: string; disabled: boolean }
type SlotEntry = Owned & { name: SlotName; render: SlotRenderer }
type ToolEntry = Owned & { tool: string; render: ToolRenderer }
type MessageStyleEntry = Owned & { role: MessageRole; style: MessageStyle }
type MarkdownEntry = Owned & { role: MessageRole; transform: MarkdownTransformer }
type CommandEntry = { owner: string; name: string; description: string; hint?: string; run: (args: string, actions: TuiActions) => void; replaces?: true }
type PageEntry = Owned & { id: string; page: ExtensionPage; replaces?: true }
type ModalEntry = Owned & { id: string; modal: ExtensionModal }
/** A footer segment (`api.footerSegment`, drawn from `ext:<id>` in `footerRows`) or a session figure (`api.stat`, from `ext:<id>` in `topbarStats`). */
type PartEntry = Owned & { kind: "footer" | "stat" | "button"; id: string; render: (input: never) => unknown }
const PART_ID = /^[a-z0-9_-]{1,32}$/
type ActionEntry = { owner: string; id: string; title: string; description: string; run: (actions: TuiActions) => void }

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 160)

/** A short single-line label (a command summary, a page title). */
const oneLine = (text: unknown) => clean(text).trim().slice(0, 120)

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`took longer than ${ms} ms`)), ms)
    timer.unref?.()
  })
  try {
    return await Promise.race([work, timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** What the file is called in a problem line: the folder of `name/index.ts`, else the file without its extension. */
function labelOf(file: string) {
  const base = path.basename(file)
  return /^index\.(ts|js)$/.test(base) ? path.basename(path.dirname(file)) : base.replace(/\.(ts|js)$/, "")
}

export type ExtensionRuntimeOptions = {
  /** Schedules a frame (the app coalesces them). */
  redraw(): void
  /** A problem was recorded (load failure, a renderer disabled…); the app shows a toast once per extension. */
  onProblem?(problem: ExtensionProblem): void
  /** Registrations or disabled renderers changed what the transcript and the keymap should do. */
  onChange?(): void
  /** Built-in `/command` names; an extension command with one of them is ignored. */
  reservedCommands?: ReadonlySet<string>
  /** How a module is imported; tests and the loader both use the default. */
  importModule?(url: string): Promise<unknown>
  /** How long `tui(api)` may take before the extension is given up on (HOOK_TIMEOUT_MS by default). */
  timeoutMs?: number
  settings?: { get(key?: string): unknown; set(values: Record<string, unknown>): void }
  /** The live session stats `api.stats()` and `api.onStats()` read (the app's stats hub); without it `stats()` is the empty snapshot and `onStats` never fires. */
  stats?: { read(): SessionStats; subscribe(listener: (stats: SessionStats) => void): () => void }
  /** What `api.usage()` reads (context, tokens, provider quota); without it `usage()` answers that nothing is known. */
  usage?: { read(): UsageSnapshot }
  disabled?: readonly string[]
  revision?: number
  navigate?(id: string): void
  plugin?: import("./plugin-adapter").RowPluginContext
}

export function createExtensionRuntime(options: ExtensionRuntimeOptions) {
  const reserved = options.reservedCommands ?? new Set<string>()
  const importModule = options.importModule ?? ((url: string) => import(url))
  const loaded: LoadedExtension[] = []
  const problems: ExtensionProblem[] = []
  /** Modules that could not be used (import error, wrong shape, `tui()` threw): the candidate of a reload is judged by these. */
  const failed: Array<{ file: string; extension: string; message: string }> = []
  /** An extension command, page or name that another extension replaced; `winner` is the one still working. */
  const conflicts: ExtensionConflictNote[] = []
  /** Extension names already loaded, with the file that holds each: two packages that ship the very same file load it once, quietly. */
  const seen = new Map<string, string>()
  /** One registry holds every view and every legacy hook (`slot`, `renderTool`, `renderMessage`); the lists below are its live lists of the hooks, drawn with their own rules. */
  const viewRegistry = createViewRegistry({ problem: (owner, text) => problem(owner, text), changed: () => changed() })
  const slots = viewRegistry.list<SlotEntry>("slot")
  const parts: PartEntry[] = []
  const tools = viewRegistry.list<ToolEntry>("tool")
  const markdowns: MarkdownEntry[] = []
  const messageStyles: MessageStyleEntry[] = []
  const messages = viewRegistry.list<Owned & { role: MessageRole; render: MessageRenderer }>("message")
  const prompts: Array<Owned & { render: PromptRenderer }> = []
  const chrome: Array<Owned & { value: PromptChrome }> = []
  const widgets: Array<Owned & { surface: "tray" | "sidebar"; id: string; widget: ExtensionWidget }> = []
  const commentTransforms: Array<Owned & { transform: (message: string, context: { readonly comments: readonly PendingComment[]; readonly note: string }) => string | undefined }> = []
  const disposers: Array<{ owner: string; dispose(): void | Promise<void> }> = []
  const starters: Array<{ owner: string; start(): void }> = []
  let started = false
  const keys: ExtensionKey[] = []
  const commands: CommandEntry[] = []
  const pages: PageEntry[] = []
  const modals: ModalEntry[] = []
  const actionEntries: ActionEntry[] = []
  /** Everything an extension registered that another one could also register, for the precedence report. Resolved by `claims()` from the load order. */
  const claimed: Array<{ surface: PrecedenceSurface; name: string; owner: string }> = []
  /** Palette entries, help sections, settings rows and page sections extensions add (lists.ts); empty and never read until one registers. */
  const lists = createLists({ guard: (entry, what, work) => guard(entry, what, work), fail: (message) => { throw new TypeError(`[EXT]: ${message}`) }, changed: () => changed() })
  let generation = 0
  let loading = false
  let disposed = false
  const theme = () => Object.freeze({ name: activeTheme().name, colors: Object.freeze({ ...activeTheme().colors }) })
  const context = (message: MessageData, width: number) => Object.freeze({ message: Object.freeze({ ...message, ...(message.meta ? { meta: Object.freeze({ ...message.meta }) } : {}) }), width, theme: theme() })

  function sameFile(a: string, b: string) {
    try { return readFileSync(a).equals(readFileSync(b)) } catch { return false }
  }

  function problem(extension: string, message: string) {
    const entry = { extension, message }
    problems.push(entry)
    options.onProblem?.(entry)
  }

  /** A module that cannot be used: a problem, and a failure the app weighs before it swaps this runtime in. */
  function broken(file: ExtensionFile, extension: string, message: string) {
    failed.push({ file: file.file, extension, message })
    problem(extension, message)
  }

  function changed() {
    generation++
    if (!loading) {
      options.onChange?.()
      options.redraw()
    }
  }

  /** Runs extension code; a throw disables the entry (when it has a flag) and records one problem. */
  function trip(entry: { owner: string; disabled?: boolean }, what: string, error: unknown) {
    if (entry.disabled === false) entry.disabled = true
    generation++
    problem(entry.owner, `${what} ${entry.disabled === undefined ? "failed" : "disabled"}: ${messageOf(error)}`)
    // The entry is gone from this frame on; the app repaints without it.
    options.onChange?.()
  }

  function guard<T>(entry: { owner: string; disabled?: boolean }, what: string, work: () => T): T | undefined {
    try {
      const result = work()
      // An async hook reports its rejection here, on the extension's account; nobody else awaits it.
      if (result instanceof Promise) result.catch((error) => trip(entry, what, error))
      return result
    } catch (error) {
      trip(entry, what, error)
      return undefined
    }
  }

  /** Extensions that failed after loading (an async start, a timer, a promise nobody awaited): reported once, then quiet. */
  const faulted = new Set<string>()

  /** The whole extension stops: what it registered is removed, so the app falls back to its defaults. */
  function fault(owner: string, what: string, error: unknown) {
    if (faulted.has(owner)) return
    faulted.add(owner)
    removeOwner(owner)
    generation++
    problem(owner, `${what} failed: ${error instanceof Error && error.name !== "Error" ? `${error.name}: ` : ""}${messageOf(error)}`)
    options.onChange?.()
    options.redraw()
  }

  /** The extension whose file (or folder, for `name/index.ts`) the error was thrown in; MendCode's own frames are not claimed. */
  function ownerOf(error: unknown) {
    const file = originFile(error)
    if (!file) return undefined
    for (const [name, source] of seen) if (/^index\.(ts|js)$/.test(path.basename(source)) ? file.startsWith(path.dirname(source) + path.sep) : file === source) return name
    return undefined
  }

  const unregisterFaults = registerFaultSink((error) => {
    if (disposed) return false
    const owner = ownerOf(error)
    if (owner === undefined) return false
    fault(owner, "background work", error)
    return true
  })

  function removeOwner(owner: string) {
    for (let index = starters.length - 1; index >= 0; index--) if (starters[index]!.owner === owner) starters.splice(index, 1)
    for (let index = disposers.length - 1; index >= 0; index--) if (disposers[index]!.owner === owner) {
      const entry = disposers.splice(index, 1)[0]!
      guard(entry, "dispose", entry.dispose)
    }
    viewRegistry.removeOwner(owner)
    for (let i = claimed.length - 1; i >= 0; i--) if (claimed[i]!.owner === owner) claimed.splice(i, 1)
    for (const list of [slots, parts, tools, markdowns, pages, modals, messageStyles, messages, prompts, chrome, widgets, commentTransforms] as Owned[][])
      for (let i = list.length - 1; i >= 0; i--) if (list[i]!.owner === owner) list.splice(i, 1)
    for (const list of [keys, commands, actionEntries] as Array<Array<{ owner: string }>>) for (let i = list.length - 1; i >= 0; i--) if (list[i]!.owner === owner) list.splice(i, 1)
    lists.removeOwner(owner)
  }

  function makeApi(owner: string, dir: string): TuiExtensionAPI {
    const fail = (message: string): never => {
      throw new TypeError(`[EXT]: ${message}`)
    }
    let accepting = true
    let alive = true
    const pendingSettings: Record<string, unknown> = {}
    function get(): Record<string, unknown>
    function get(key: string): unknown
    function get(key?: string): unknown {
      return key === undefined ? { ...(options.settings?.get() as Record<string, unknown> ?? {}), ...pendingSettings } : Object.hasOwn(pendingSettings, key) ? pendingSettings[key] : options.settings?.get(key)
    }
    const check = () => { if (disposed || !accepting) fail("registration after tui() settled") }
    const set = (key: string | Record<string, unknown>, value?: unknown) => {
      if (disposed || !alive || faulted.has(owner)) fail("extension was disposed or failed")
      const patch = typeof key === "string" ? { [key]: value } : key
      const errors = tuiProblems(patch)
      if (errors.length) fail(errors.join("; "))
      if (!options.settings) fail("settings are unavailable")
      if (accepting) Object.assign(pendingSettings, patch)
      else options.settings!.set(patch)
    }
    const addPart = (kind: PartEntry["kind"], id: string, render: unknown) => {
      check()
      const what = kind === "footer" ? "footerSegment" : kind === "button" ? "sidebarButton" : "stat"
      if (typeof id !== "string" || !PART_ID.test(id)) fail(`${what} id "${String(id)}" must be lower case letters, digits, - and _ (at most 32)`)
      if (typeof render !== "function") fail(`${what} ${id} needs a function`)
      for (let i = parts.length - 1; i >= 0; i--) if (parts[i]!.kind === kind && parts[i]!.id === id) {
        const [replaced] = parts.splice(i, 1)
        if (replaced!.owner !== owner) conflicts.push({ winner: owner, loser: replaced!.owner, message: `${what} ext:${id} of ${replaced!.owner} is replaced by ${owner}, which loads later` })
      }
      parts.push({ owner, kind, id, render: render as (input: never) => unknown, disabled: false })
      claimed.push({ surface: "views", name: `${kind}:${id}`, owner })
      changed()
    }
    const api: TuiExtensionAPI = {
      version: EXTENSION_API_VERSION,
      dir,
      slot(name, render) {
        check()
        if (!SLOT_NAMES.has(name) && !/^sidebar:[a-zA-Z0-9_-]+$/.test(name)) fail(`unknown slot "${String(name)}"`)
        if (typeof render !== "function") fail(`slot ${name} needs a function`)
        viewRegistry.add("slot", name, { owner, name, render, disabled: false })
        changed()
      },
      renderTool(tool, render) {
        check()
        if (typeof tool !== "string" || !tool) fail("renderTool needs a tool name")
        if (tool.indexOf("*") !== -1 && tool.indexOf("*") !== tool.length - 1) fail(`renderTool ${tool}: "*" may only end the name ("mcp__*", "*")`)
        if (typeof render !== "function") fail(`renderTool ${tool} needs a function`)
        viewRegistry.add("tool", tool, { owner, tool, render, disabled: false })
        changed()
      },
      messageStyle(role, style) {
        check()
        if (!MESSAGE_ROLES.has(role)) fail("unknown message role")
        if (!style || typeof style !== "object") fail("messageStyle needs an object")
        const safe: MessageStyle = {}
        for (const field of ["icon", "lead"] as const) if (typeof style[field] === "string") safe[field] = oneLine(style[field]).slice(0, 4)
        for (const field of ["label", "tint"] as const) if (typeof style[field] === "boolean") safe[field] = style[field]
        if (typeof style.label === "string") safe.label = oneLine(style.label)
        if (style.layout === "quiet" || style.layout === "classic") safe.layout = style.layout
        messageStyles.push({ owner, role, style: safe, disabled: false })
        changed()
      },
      renderMessage(role, render) {
        check()
        if (!MESSAGE_ROLES.has(role) || typeof render !== "function") fail("renderMessage needs a role and function")
        viewRegistry.add("message", role, { owner, role, render, disabled: false })
        changed()
      },
      markdown(roleOrTransform: MessageRole | ((text: string) => string), renderer?: MarkdownTransformer) {
        check()
        const role = typeof roleOrTransform === "function" ? "assistant" : roleOrTransform
        const transform = typeof roleOrTransform === "function" ? roleOrTransform : renderer
        if (!MESSAGE_ROLES.has(role)) fail("unknown markdown role")
        if (typeof transform !== "function") fail("markdown needs a function")
        markdowns.push({ owner, role, transform: transform!, disabled: false })
        changed()
      },
      prompt: {
        replace(render) {
          check()
          if (typeof render !== "function") fail("prompt.replace needs a function")
          prompts.push({ owner, render, disabled: false })
          changed()
        },
        chrome(value) {
          check()
          if (!value || typeof value !== "object") fail("prompt.chrome needs an object")
          const patch = { ...(value.lead !== undefined ? { promptLead: value.lead } : {}), ...(value.border !== undefined ? { promptBorder: value.border } : {}), ...(value.preset !== undefined ? { promptChrome: value.preset } : {}) }
          if (tuiProblems(patch).length) fail("invalid prompt chrome")
          chrome.push({ owner, value: { ...value, ...(value.lead !== undefined ? { lead: oneLine(value.lead) } : {}) }, disabled: false })
          changed()
        },
      },
      widget(surface, id, widget) {
        check()
        if (!["tray", "sidebar"].includes(surface) || !/^[\w-]+$/.test(id) || typeof widget?.title !== "string" || typeof widget.render !== "function") fail("invalid widget")
        widgets.push({ owner, surface, id, widget: { title: oneLine(widget.title), render: widget.render }, disabled: false })
        claimed.push({ surface: "widgets", name: `${surface}:${id}`, owner })
        changed()
      },
      settings: { get, set },
      onDispose(dispose) { check(); if (typeof dispose !== "function") fail("onDispose needs a function"); disposers.push({ owner, dispose }) },
      onStart(start) { check(); if (typeof start !== "function") fail("onStart needs a function"); starters.push({ owner, start }) },
      key(key, run) {
        check()
        if (typeof run !== "function") fail("key needs a function")
        const parsed = parseKeySpec(String(key))
        if (!parsed.ok) return problem(owner, `key ${parsed.error}`)
        keys.push({ spec: String(key), run, owner })
        claimed.push({ surface: "keybindings", name: String(key).toLowerCase(), owner })
        changed()
      },
      command(name, description, run, replaceOptions) {
        check()
        if (typeof run !== "function") fail("command needs a function")
        const command = String(name).replace(/^\//, "").toLowerCase()
        if (!COMMAND_NAME.test(command)) return problem(owner, `command "${String(name)}" is not a valid name`)
        const replaces = replaceOptions?.replaces === true
        if (reserved.has(command) && !replaces) return problem(owner, `command /${command} is built in and cannot be replaced (pass { replaces: true } to take its place)`)
        for (let i = commands.length - 1; i >= 0; i--) if (commands[i]!.name === command) {
          const [replaced] = commands.splice(i, 1)
          if (replaced!.owner !== owner) conflicts.push({ winner: owner, loser: replaced!.owner, message: `/${command} of ${replaced!.owner} is replaced by ${owner}, which loads later` })
        }
        commands.push({ owner, name: command, description: oneLine(description), ...(typeof replaceOptions?.argumentHint === "string" && replaceOptions.argumentHint.trim() ? { hint: oneLine(replaceOptions.argumentHint) } : {}), run, ...(replaces && reserved.has(command) ? { replaces: true as const } : {}) })
        claimed.push({ surface: "commands", name: `/${command}`, owner })
        changed()
      },
      page(id, page, replaceOptions) {
        check()
        if (typeof id !== "string" || !PAGE_ID.test(id)) fail(`page id "${String(id)}" is not valid`)
        if (typeof page?.render !== "function" || typeof page.title !== "string") fail(`page ${id} needs a title and render()`)
        const replaces = replaceOptions?.replaces === true
        if (replaces && !reserved.has(id)) return problem(owner, `page ${id}: no built-in page of that name to replace`)
        for (let i = pages.length - 1; i >= 0; i--) if (pages[i]!.id === id) {
          const [replaced] = pages.splice(i, 1)
          if (replaced!.owner !== owner) conflicts.push({ winner: owner, loser: replaced!.owner, message: `page ${id} of ${replaced!.owner} is replaced by ${owner}, which loads later` })
        }
        pages.push({ owner, id, page, disabled: false, ...(replaces ? { replaces: true as const } : {}) })
        claimed.push({ surface: "pages", name: id, owner })
        changed()
      },
      modal(id, modal) {
        check()
        if (typeof id !== "string" || !PAGE_ID.test(id)) fail(`modal id "${String(id)}" is not valid`)
        if (typeof modal?.render !== "function" || typeof modal.title !== "string") fail(`modal ${id} needs a title and render()`)
        if (modal.onKey !== undefined && typeof modal.onKey !== "function") fail(`modal ${id}: onKey must be a function`)
        if (modal.width !== undefined && typeof modal.width !== "function" && (typeof modal.width !== "number" || !Number.isFinite(modal.width) || modal.width <= 0)) fail(`modal ${id}: width must be a positive number or a function`)
        for (let i = modals.length - 1; i >= 0; i--) if (modals[i]!.id === id) {
          const [replaced] = modals.splice(i, 1)
          if (replaced!.owner !== owner) conflicts.push({ winner: owner, loser: replaced!.owner, message: `modal ${id} of ${replaced!.owner} is replaced by ${owner}, which loads later` })
        }
        modals.push({ owner, id, modal, disabled: false })
        claimed.push({ surface: "pages", name: `modal:${id}`, owner })
        changed()
      },
      action(id, run, settings) {
        check()
        if (typeof id !== "string" || !PAGE_ID.test(id)) fail(`action id "${String(id)}" is not valid`)
        if (typeof run !== "function") fail(`action ${id} needs a function`)
        for (let i = actionEntries.length - 1; i >= 0; i--) if (actionEntries[i]!.id === id) {
          const [replaced] = actionEntries.splice(i, 1)
          if (replaced!.owner !== owner) conflicts.push({ winner: owner, loser: replaced!.owner, message: `action ${id} of ${replaced!.owner} is replaced by ${owner}, which loads later` })
        }
        const title = typeof settings?.title === "string" && oneLine(settings.title) ? oneLine(settings.title) : id
        actionEntries.push({ owner, id, title, description: typeof settings?.description === "string" ? oneLine(settings.description) : "", run })
        claimed.push({ surface: "commands", name: `action:${id}`, owner })
        changed()
      },
      view(name: string, render: unknown, settings?: { handles?: unknown; optionColors?: unknown }) {
        check()
        const legacy = name === "slashMenu"
        const slot = legacy ? "slash.menu" : name
        if (!isViewSlot(slot) && !(typeof slot === "string" && (CUSTOM_SLOT_NAME.test(slot) || SIDEBAR_SECTION.test(slot)))) fail(`unknown view slot "${String(name)}" (known: ${VIEW_SLOT_NAMES.join(", ")}, or a custom slot like "ext:name" an extension defined)`)
        if (typeof render !== "function") fail(`view ${String(name)} needs a function`)
        viewRegistry.register(owner, slot, render as (input: never) => unknown, legacy, Array.isArray(settings?.handles) ? settings.handles.filter((item): item is string => typeof item === "string") : [], slot === "approval" || slot === "question" ? cleanOptionColors(settings?.optionColors, isThemeRole) : undefined)
        claimed.push({ surface: "views", name: slot, owner })
      },
      palette: { provider: (provide) => lists.register.palette(owner, provide) },
      help: { section: (section) => lists.register.help(owner, section) },
      settingsRow: (row) => lists.register.setting(owner, row),
      pageSection: (page, section) => lists.register.pageSection(owner, page, section),
      pageLayout: (page, layout) => lists.register.layout(owner, page, layout),
      homeSection: (section) => lists.register.pageSection(owner, "home", section),
      defineSlot(name, slotOptions) {
        check()
        if (typeof name !== "string" || !CUSTOM_SLOT_NAME.test(name)) fail(`slot name "${String(name)}" must look like "extension:name" in lower case`)
        if (typeof slotOptions?.label !== "string" || !slotOptions.label.trim()) fail(`slot ${name} needs a label`)
        if (slotOptions.kind !== undefined && slotOptions.kind !== "block" && slotOptions.kind !== "chrome") fail(`slot ${name}: kind is block or chrome`)
        if (slotOptions.actions !== undefined && (!Array.isArray(slotOptions.actions) || slotOptions.actions.some((action) => typeof action !== "string" || !/^[a-z][a-z0-9-]{0,30}$/.test(action)))) fail(`slot ${name}: actions are short lower-case ids`)
        if (!viewRegistry.define(owner, name, { ...slotOptions, label: oneLine(slotOptions.label) })) return problem(owner, `slot ${name} is already defined by another extension`)
        claimed.push({ surface: "views", name, owner })
      },
      drawSlot(name, model, size) {
        if (disposed || !alive || faulted.has(owner)) return undefined
        if (!viewRegistry.isDefined(name) || !viewRegistry.has(name)) return undefined
        const width = Math.max(1, Math.floor(Number(size?.width) || 0))
        const height = Math.max(1, Math.floor(Number(size?.height) || 0))
        const theme = activeTheme()
        const result = viewRegistry.call(name, model, { width, height, theme: { name: theme.name, colors: theme.colors }, ascii: false, now: Date.now() }, { memo: "none", validArg: () => true })
        return result && "lines" in result ? { lines: result.lines, hits: result.hits } : undefined
      },
      footerSegment(id, render) { addPart("footer", id, render) },
      stat(id, render) { addPart("stat", id, render) },
      sidebarButton(id, render) { addPart("button", id, render) },
      redraw() {
        if (!disposed) options.redraw()
      },
      comments: {
        beforeSend(transform) {
          check()
          if (typeof transform !== "function") fail("comments.beforeSend needs a function")
          commentTransforms.push({ owner, transform, disabled: false })
        },
      },
      stats: () => options.stats?.read() ?? NO_STATS,
      usage: () => options.usage?.read() ?? NO_USAGE,
      onStats(listener) {
        if (disposed || !alive || faulted.has(owner)) fail("extension was disposed or failed")
        if (typeof listener !== "function") fail("onStats needs a function")
        if (!options.stats) return () => {}
        const entry = { owner, disabled: false }
        const stop = options.stats.subscribe((stats) => {
          if (!entry.disabled && !disposed && !faulted.has(owner)) guard(entry, "stats listener", () => listener(stats))
        })
        disposers.push({ owner, dispose: stop })
        return stop
      },
    }
    return Object.assign(api, { seal(success: boolean) {
      accepting = false
      alive = success
      if (success && Object.keys(pendingSettings).length) options.settings?.set({ ...pendingSettings })
      for (const key of Object.keys(pendingSettings)) delete pendingSettings[key]
    } })
  }

  async function loadOne(file: ExtensionFile) {
    const label = labelOf(file.file)
    let mod: unknown
    try {
      if (file.plugin?.error) throw new Error(file.plugin.error)
      if (!file.plugin && !options.importModule) {
        // A syntax error or a missing import is found without importing: the runtime would remember the failed import and refuse the fix.
        const bad = preflightModule(file.file)
        if (bad) throw new Error(bad)
      }
      if (options.revision !== undefined && !options.importModule) {
        const cache = createRequire(import.meta.url).cache
        for (const key of Object.keys(cache)) if (key === file.file || key.startsWith(file.dir + path.sep)) delete cache[key]
      }
      mod = await withTimeout(Promise.resolve(importModule(pathToFileURL(file.file).href + (options.revision === undefined ? "" : `?ui=${options.revision}`))), IMPORT_TIMEOUT_MS)
    } catch (error) {
      return broken(file, label, `failed to load: ${messageOf(error)}`)
    }
    const extension = (file.plugin ? adaptRowPlugin(mod as Record<string, unknown>, file, options.navigate, options.plugin) : (mod as { default?: unknown } | null)?.default) as Partial<Extension> | null | undefined
    if (typeof extension !== "object" || extension === null) return broken(file, label, "default export must be { name, tui? }")
    const name = typeof extension.name === "string" ? clean(extension.name).trim() : ""
    if (!name || name.length > 64) return broken(file, label, "extension needs a name (1-64 characters)")
    if (extension.tui !== undefined && typeof extension.tui !== "function") return broken(file, name, "tui must be a function")
    if (extension.daemon !== undefined && typeof extension.daemon !== "function") return broken(file, name, "daemon must be a function")
    const first = seen.get(name)
    if (first !== undefined) return sameFile(first, file.file) ? undefined : problem(name, `another extension is already called ${name}; ${label} skipped`)
    seen.set(name, file.file)
    const enabled = !options.disabled?.includes(name)
    if (enabled && typeof extension.tui === "function") {
      const api = makeApi(name, file.dir) as TuiExtensionAPI & { seal(success: boolean): void }
      try {
        // Only `tui` runs here; the daemon half belongs to the daemon.
        await withTimeout(Promise.resolve(extension.tui(api)), options.timeoutMs ?? HOOK_TIMEOUT_MS)
        api.seal(true)
      } catch (error) {
        api.seal(false)
        removeOwner(name)
        return broken(file, name, `tui() failed: ${messageOf(error)}`)
      }
    }
    loaded.push({ name, file: file.file, source: file.source, ...(file.pkg ? { pkg: file.pkg } : {}), tui: typeof extension.tui === "function", daemon: typeof extension.daemon === "function", enabled })
  }

  const loadedFiles = new Set<string>()

  return {
    loaded: loaded as readonly LoadedExtension[],
    problems: problems as readonly ExtensionProblem[],
    failed: failed as ReadonlyArray<{ file: string; extension: string; message: string }>,
    conflicts: conflicts as readonly ExtensionConflictNote[],
    /** Safe to call more than once: each disposer runs the first time only. */
    async dispose() {
      disposed = true
      unregisterFaults()
      starters.length = 0
      const pending = disposers.splice(0).map((entry) => guard(entry, "dispose", entry.dispose)).filter((result): result is Promise<void> => result instanceof Promise)
      viewRegistry.clear()
      lists.clear()
      claimed.length = 0
      for (const list of [slots, parts, tools, markdowns, messageStyles, messages, prompts, chrome, widgets, keys, commands, pages, modals, actionEntries]) list.length = 0
      // An extension that stops a process waits for it; a stuck one does not hold the copy that replaces it for more than this.
      if (pending.length) await Promise.race([Promise.allSettled(pending), new Promise((resolve) => setTimeout(resolve, DISPOSE_WAIT_MS).unref?.())])
    },
    /** This copy is live (the one it replaced is disposed): what extensions asked to start now starts, once. */
    start() {
      if (started || disposed) return
      started = true
      for (const entry of starters.splice(0)) {
        // An extension that faulted on an earlier callback runs no more of them: its disposers are gone, so what they start would never stop.
        if (faulted.has(entry.owner)) continue
        const failed = (error: unknown) => fault(entry.owner, "start", error)
        try {
          const result: unknown = entry.start()
          if (result instanceof Promise) result.catch(failed)
        } catch (error) {
          failed(error)
        }
      }
    },
    /** Bumps whenever a renderer or transform is added, removed or disabled. */
    get generation() {
      return generation
    },
    /** False until some extension registered something: the frame code checks this first and does nothing more. */
    get active() {
      return !disposed && slots.length + parts.length + tools.length + messageStyles.length + messages.length + prompts.length + chrome.length + widgets.length + markdowns.length + keys.length + commands.length + pages.length + modals.length + actionEntries.length + viewRegistry.size + lists.size > 0
    },
    /** Imports each module (once per file, in order) and runs its `tui`. Notifies once at the end. */
    async load(files: readonly ExtensionFile[]) {
      loading = true
      try {
        for (const file of files) {
          if (loadedFiles.has(file.file)) continue
          loadedFiles.add(file.file)
          await loadOne(file)
        }
      } finally {
        loading = false
      }
      changed()
    },
    keys: (): readonly ExtensionKey[] => keys,
    /** What the loaded extensions registered, ranked by load order (the daemon's layer order, later wins): input of the precedence report. */
    claims(): PrecedenceClaim[] {
      return claimed.flatMap(({ surface, name, owner }) => {
        const rank = loaded.findIndex((extension) => extension.name === owner)
        const extension = loaded[rank]
        return extension ? [{ surface, name, rank, layer: extension.pkg ? `profile ${extension.source}:${extension.pkg}` : extension.source }] : []
      })
    },
    /** What each loaded extension registered in this terminal (for `/extensions`); a slot or renderer an error disabled says so. */
    registrations(): TerminalRegistration[] {
      const flag = (entry: Owned) => (entry.disabled ? " (disabled)" : "")
      return loaded.map((extension) => ({
        name: extension.name,
        slots: slots.filter((entry) => entry.owner === extension.name).map((entry) => `${entry.name}${flag(entry)}`),
        keys: keys.filter((entry) => entry.owner === extension.name).map((entry) => entry.spec),
        commands: commands.filter((entry) => entry.owner === extension.name).map((entry) => `/${entry.name}${entry.replaces ? " (replaces the built-in)" : ""}`),
        pages: pages.filter((entry) => entry.owner === extension.name).map((entry) => `${entry.id}${entry.replaces ? " (replaces the built-in)" : ""}${flag(entry)}`),
        modals: modals.filter((entry) => entry.owner === extension.name).map((entry) => `${entry.id}${flag(entry)}`),
        actions: [...actionEntries.filter((entry) => entry.owner === extension.name).map((entry) => entry.id), ...lists.names(extension.name)],
        renderers: [...viewRegistry.definitions().filter((entry) => entry.owner === extension.name).map((entry) => `defines:${entry.name}`), ...viewRegistry.status().filter((entry) => entry.owner === extension.name && !entry.slot.startsWith("@")).map((entry) => `view:${entry.slot}${entry.tripped ? " (disabled)" : ""}`), ...tools.filter((entry) => entry.owner === extension.name).map((entry) => `${entry.tool}${flag(entry)}`), ...messageStyles.filter((entry) => entry.owner === extension.name).map((entry) => `messageStyle:${entry.role}${flag(entry)}`), ...messages.filter((entry) => entry.owner === extension.name).map((entry) => `message:${entry.role}${flag(entry)}`), ...prompts.filter((entry) => entry.owner === extension.name).map((entry) => `prompt.replace${flag(entry)}`), ...widgets.filter((entry) => entry.owner === extension.name).map((entry) => `${entry.surface}:${entry.id}${flag(entry)}`), ...parts.filter((entry) => entry.owner === extension.name).map((entry) => `${entry.kind === "footer" ? "footerSegment" : "stat"}:ext:${entry.id}${flag(entry)}`)],
        transforms: markdowns.filter((entry) => entry.owner === extension.name).length,
      }))
    },
    commands: (): ReadonlyArray<{ name: string; description: string; hint?: string }> => commands.map(({ name, description, hint }) => ({ name, description, ...(hint ? { hint } : {}) })),
    /**
     * The view-slot registry (docs/views.md): `has`/`call` are what the view host uses; `status` and `reset` feed
     * `/customize` → Views. Faults open a circuit breaker per view; nothing a view does reaches a frame.
     */
    views: { has: viewRegistry.has, call: viewRegistry.call, handles: viewRegistry.handles, optionColors: viewRegistry.optionColors, status: viewRegistry.status, reset: viewRegistry.reset } satisfies CustomViews & { status: ViewRegistry["status"]; reset: ViewRegistry["reset"] },
    hasSlot: (name: SlotName) => slots.some((entry) => entry.name === name && !entry.disabled),
    /** The extension that draws `name` (the last one loaded wins, as in `slot`), for a page that says who owns a part of the screen. */
    slotOwner: (name: SlotName): string | undefined => slots.findLast((entry) => entry.name === name && !entry.disabled)?.owner,

    /** The `sidebar:<id>` sections extensions added with `api.view` (the left list appends them when `sidebarSections` is empty); the legacy `api.slot` ones draw only where `sidebarSections` names them. */
    sidebarSectionIds: (): string[] => viewRegistry.sidebarSections(),
    /** Whether something draws the section: a view of that name, or a slot. */
    hasSidebarSection: (name: string): boolean => viewRegistry.has(name) || slots.some((entry) => entry.name === name && !entry.disabled),
    /** The rows of one section of the left list: the view `sidebar:<id>`, else the slot of that name; undefined when nobody draws it. */
    sidebarSection(name: string, context: SlotContext, model: Readonly<Record<string, unknown>>): Line[] | undefined {
      if (viewRegistry.has(name)) {
        const theme = activeTheme()
        const result = viewRegistry.call(name, model, { width: context.width, height: context.height, theme: { name: theme.name, colors: theme.colors }, ascii: false, now: Date.now() }, { memo: "none", validArg: () => true })
        if (result && "lines" in result) return result.lines
      }
      return this.slot(name as SlotName, context)
    },

    /** Lines for a slot, theme-mapped and fitted to `ctx.width`; undefined when no extension draws there (keep the default). */
    slot(name: SlotName, ctx: SlotContext): Line[] | undefined {
      const entries = slots.filter((entry) => entry.name === name && !entry.disabled)
      if (entries.length === 0) return undefined
      const frozen = Object.freeze({ ...ctx })
      const cap = Math.max(1, Math.min(MAX_ROWS, ctx.height))
      const draw = (entry: SlotEntry) => guard(entry, `slot ${name}`, () => {
        const result = entry.render(frozen)
        return result === undefined ? undefined : themeLines(result, cap)
      })
      if (REPLACE_SLOTS.has(name)) {
        for (let i = entries.length - 1; i >= 0; i--) {
          const lines = draw(entries[i]!)
          if (lines) return lines.map((line) => fit(line, ctx.width))
        }
        return undefined
      }
      const out = entries.flatMap((entry) => draw(entry) ?? [])
      return out.length > 0 ? out.map((line) => fit(line, ctx.width)) : undefined
    },

    /** One row for `footer.left` / `footer.right`: the first line of each extension, side by side, at most `ctx.width` cells. */
    row(name: SlotName, ctx: SlotContext): Line | undefined {
      const entries = slots.filter((entry) => entry.name === name && !entry.disabled)
      if (entries.length === 0) return undefined
      const frozen = Object.freeze({ ...ctx })
      const parts = entries.flatMap((entry) => {
        const lines = guard(entry, `slot ${name}`, () => {
          const result = entry.render(frozen)
          return result === undefined ? undefined : themeLines(result, 1)
        })
        return lines?.[0]?.length ? [lines[0]] : []
      })
      if (parts.length === 0) return undefined
      return clip(parts.flatMap((part, index) => (index ? [GAP, ...part] : part)), ctx.width)
    },

    /** A replacement card body for a tool, clipped to `view.width`; undefined keeps the default card. */
    tool(view: ToolView): Line[] | undefined {
      // Exact names first, then the longest `prefix*`, then `*`; among equals the later registration wins. A renderer that
      // answers undefined passes the call to the next one.
      const candidates = tools
        .map((entry, index) => ({ entry, index, rank: entry.disabled ? -1 : toolMatch(entry.tool, view.tool) }))
        .filter((candidate) => candidate.rank >= 0)
        .sort((a, b) => b.rank - a.rank || b.index - a.index)
      if (!candidates.length) return undefined
      const args: ToolArgs = view.input ? Object.freeze({ detail: view.detail, ...view.input }) : Object.freeze({ detail: view.detail })
      for (const { entry } of candidates) {
        const lines = guard(entry, `renderTool ${entry.tool}`, () => {
          const result = entry.render({
            tool: view.tool,
            detail: view.detail,
            args,
            final: view.input !== undefined,
            output: view.output,
            status: view.status === "running" ? "running" : view.status === "ok" || view.status === undefined ? "ok" : "error",
            width: view.width,
            expanded: view.expanded,
          })
          return result === undefined ? undefined : themeLines(result, MAX_ROWS)
        })
        if (lines) return lines.map((line) => clip(line, view.width))
      }
      return undefined
    },

    messageStyle(role: MessageRole): MessageStyle | undefined {
      const entries = messageStyles.filter((entry) => !entry.disabled && entry.role === role)
      return entries.length ? Object.assign({}, ...entries.map((entry) => entry.style)) : undefined
    },
    /** Assistant markdown through every transform, in load order. */
    markdown(text: string, message: MessageData = { role: "assistant", text }, width = 80): string {
      let out = text
      for (const entry of markdowns) {
        if (entry.disabled || entry.role !== message.role) continue
        const next = guard(entry, "markdown transform", () => {
          const result = entry.transform(out, context(message, width))
          if (typeof result !== "string") throw new TypeError(`expected a string, got ${typeof result}`)
          return result
        })
        if (next !== undefined) out = next
      }
      return out
    },
    message(message: MessageData, width: number): Line[] | undefined {
      for (const entry of messages.toReversed()) {
        if (entry.disabled || entry.role !== message.role) continue
        const result = guard(entry, `renderMessage ${message.role}`, () => {
          const rows = entry.render(context(message, width))
          return rows === undefined ? undefined : themeLines(rows, MAX_ROWS).map((row) => clip(row, width))
        })
        if (result !== undefined) return result
      }
      return undefined
    },
    /** The comments message through every `comments.beforeSend`, in load order; undefined when none changed it. A transform that throws is disabled. */
    commentEnvelope({ message, comments, note }: { message: string; comments: readonly PendingComment[]; note: string }): string | undefined {
      let out = message
      const context = Object.freeze({ comments: Object.freeze(comments.map((comment) => Object.freeze({ ...comment }))), note })
      for (const entry of commentTransforms) {
        if (entry.disabled) continue
        const next = guard(entry, "comments.beforeSend", () => {
          const result = entry.transform(out, context)
          if (result !== undefined && typeof result !== "string") throw new TypeError(`expected a string or undefined, got ${typeof result}`)
          return result
        })
        if (next !== undefined) out = next
      }
      return out === message ? undefined : out
    },
    promptChrome(): PromptChrome { return Object.assign({}, ...chrome.filter((entry) => !entry.disabled).map((entry) => entry.value)) },
    prompt(ctx: Omit<PromptContext, "theme">) {
      for (const entry of prompts.toReversed()) {
        if (entry.disabled) continue
        const result = guard(entry, "prompt.replace", () => {
          const raw = entry.render(Object.freeze({ ...ctx, lines: Object.freeze([...ctx.lines]), cursor: Object.freeze({ ...ctx.cursor }), theme: theme() }))
          if (raw === undefined) return undefined
          const lines = themeLines(raw.lines, Math.min(8, ctx.height)).map((row) => fit(row, ctx.width))
          if (!Number.isInteger(raw.cursor?.row) || !Number.isInteger(raw.cursor?.col) || raw.cursor.row < 0 || raw.cursor.row >= lines.length || raw.cursor.col < 0 || raw.cursor.col >= ctx.width) throw new TypeError("invalid prompt cursor")
          return { lines, cursor: { ...raw.cursor } }
        })
        if (result !== undefined) return result
      }
      return undefined
    },
    widgets(surface: "tray" | "sidebar", ctx: SlotContext, ids?: readonly string[]) {
      return widgets.filter((entry) => !entry.disabled && entry.surface === surface && (!ids || ids.includes(entry.id))).flatMap((entry) => {
        const body = guard(entry, `widget ${entry.id}`, () => themeLines(entry.widget.render(Object.freeze({ ...ctx })) ?? [], Math.min(8, ctx.height)).map((row) => fit(row, ctx.width)))
        return body ? [{ id: entry.id, title: entry.widget.title, body }] : []
      })
    },
    /** Whether an extension registered `ext:<id>` as a footer segment (`footer`) or a session figure (`stat`), and it is not turned off. */
    hasPart: (kind: PartEntry["kind"], id: string) => parts.some((entry) => entry.kind === kind && entry.id === id && !entry.disabled),
    /**
     * One line of an extension's footer segment or session figure, theme-mapped and cut to `width` cells; empty while it says nothing,
     * is unknown or was turned off by a fault. `input` is the slot context (footer) or the session stats (stat).
     */
    part(kind: PartEntry["kind"], id: string, input: SlotContext | SessionStats, width: number): Line {
      const entry = parts.findLast((candidate) => candidate.kind === kind && candidate.id === id && !candidate.disabled)
      if (!entry) return []
      const rows = guard(entry, `${kind === "footer" ? "footerSegment" : "stat"} ext:${id}`, () => {
        const raw = entry.render(Object.freeze({ ...input }) as never)
        if (raw === undefined || raw === "") return undefined
        return themeLines([typeof raw === "string" ? [{ text: clean(raw) }] : raw], 1)
      })
      const line = rows?.[0]
      return line?.length ? clip(line, Math.max(0, width)) : []
    },
    /**
     * What an extension's `ext:<id>` sidebar button shows now (`api.sidebarButton`), checked and cut to short single-line words;
     * undefined while none is registered, it was turned off by a fault, it answers nothing or its action is not a text.
     */
    button(id: string): SidebarButtonModel | undefined {
      const entry = parts.findLast((candidate) => candidate.kind === "button" && candidate.id === id && !candidate.disabled)
      if (!entry) return undefined
      return guard(entry, `sidebarButton ext:${id}`, () => {
        const raw = (entry.render as () => unknown)() as Partial<SidebarButtonModel> | undefined
        if (!raw || typeof raw !== "object" || typeof raw.action !== "string" || !raw.action.trim()) return undefined
        const label = typeof raw.label === "string" ? oneLine(raw.label).slice(0, 16) : undefined
        const icon = typeof raw.icon === "string" ? oneLine(raw.icon).slice(0, 8) : undefined
        const count = typeof raw.count === "number" && Number.isFinite(raw.count) ? Math.max(0, Math.floor(raw.count)) : undefined
        return { action: raw.action.trim().slice(0, 64), ...(label ? { label } : {}), ...(icon ? { icon } : {}), ...(count !== undefined ? { count } : {}), ...(raw.lit === true ? { lit: true } : {}) }
      })
    },
    hasWidgets: (surface: "tray" | "sidebar") => widgets.some((entry) => entry.surface === surface && !entry.disabled),
    footerRows(name: "footer.left" | "footer.right", ctx: SlotContext): Line[] {
      const parts = slots.filter((entry) => entry.name === name && !entry.disabled).flatMap((entry) => {
        const rows = guard(entry, `slot ${name}`, () => { const result = entry.render(Object.freeze({ ...ctx })); return result === undefined ? undefined : themeLines(result, MAX_FOOTER_ROWS) })
        return rows ? [rows] : []
      })
      return Array.from({ length: Math.min(MAX_FOOTER_ROWS, Math.max(0, ...parts.map((rows) => rows.length))) }, (_, row) => clip(parts.flatMap((part, index) => part[row] ? [...(index ? [GAP] : []), ...part[row]!] : []), ctx.width))
    },

    hasCommand: (name: string) => commands.some((candidate) => candidate.name === name.toLowerCase()) || pages.some((entry) => entry.replaces && !entry.disabled && entry.id === name.toLowerCase()),

    /** The built-in commands and pages extensions took the place of with `replaces: true`, for `/doctor` and `/extensions`. */
    replacements: (): ReadonlyArray<{ kind: "command" | "page"; name: string; owner: string }> => [
      ...commands.filter((entry) => entry.replaces).map((entry) => ({ kind: "command" as const, name: `/${entry.name}`, owner: entry.owner })),
      ...pages.filter((entry) => entry.replaces && !entry.disabled).map((entry) => ({ kind: "page" as const, name: `/${entry.id}`, owner: entry.owner })),
    ],

    /** Runs a terminal `/name args`; false when no extension has that command. */
    runCommand(name: string, args: string, actions: TuiActions): boolean {
      const entry = commands.find((candidate) => candidate.name === name.toLowerCase())
      if (!entry) {
        // A page that replaces a built-in one answers its `/name`.
        const page = pages.findLast((candidate) => candidate.replaces && !candidate.disabled && candidate.id === name.toLowerCase())
        if (!page) return false
        guard(page, `/${page.id}`, () => actions.openPage(page.id))
        return true
      }
      guard(entry, `/${entry.name}`, () => entry.run(args, actions))
      return true
    },

    /** Runs an extension key's function, keeping a throw away from the prompt. */
    runKey(key: { run: (actions: TuiActions) => void; owner: string }, actions: TuiActions) {
      guard({ owner: key.owner }, "key", () => key.run(actions))
    },

    hasPage: (id: string) => pages.some((entry) => entry.id === id && !entry.disabled),
    pageTitle: (id: string) => {
      const title = pages.find((entry) => entry.id === id)?.page.title
      return title === undefined ? undefined : oneLine(title)
    },

    /** The page's body; undefined when it is gone or threw (the app closes it). */
    renderPage(id: string, ctx: SlotContext): Line[] | undefined {
      const entry = pages.find((candidate) => candidate.id === id && !candidate.disabled)
      if (!entry) return undefined
      const frozen = Object.freeze({ ...ctx })
      const lines = guard(entry, `page ${id}`, () => themeLines(entry.page.render(frozen), Math.max(1, ctx.height)))
      return lines?.map((line) => clip(line, ctx.width))
    },

    /** Forwards a key to the open page; true when the page handled it. */
    pageKey(id: string, key: string, controls: { close(): void; redraw(): void }): boolean {
      const entry = pages.find((candidate) => candidate.id === id && !candidate.disabled)
      if (!entry?.page.onKey) return false
      return guard(entry, `page ${id} onKey`, () => entry.page.onKey!(key, controls) === true) === true
    },

    hasModal: (id: string) => modals.some((entry) => entry.id === id && !entry.disabled),
    /** The modal's title and requested width on this terminal, read when it is drawn; undefined when it is gone or disabled (a width function that throws disables it). */
    modalInfo(id: string, screen: SlotContext["screen"] & { breakpoint: SlotContext["breakpoint"] }): { title: string; width?: number } | undefined {
      const entry = modals.find((candidate) => candidate.id === id && !candidate.disabled)
      if (!entry) return undefined
      const wanted = entry.modal.width
      const width = typeof wanted === "function" ? guard(entry, `modal ${id} width`, () => {
        const value = wanted(Object.freeze({ ...screen }))
        if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw new TypeError(`expected a positive number, got ${String(value)}`)
        return value
      }) : wanted
      if (entry.disabled) return undefined
      return { title: oneLine(entry.modal.title) || id, ...(width !== undefined ? { width } : {}) }
    },
    /** The modal's body at `ctx.width` × `ctx.height`; undefined when it is gone or threw (the app closes it). */
    renderModal(id: string, ctx: SlotContext): Line[] | undefined {
      const entry = modals.find((candidate) => candidate.id === id && !candidate.disabled)
      if (!entry) return undefined
      const frozen = Object.freeze({ ...ctx })
      const lines = guard(entry, `modal ${id}`, () => themeLines(entry.modal.render(frozen), Math.max(1, ctx.height)))
      return lines?.map((line) => clip(line, ctx.width))
    },
    /** Forwards a key to the open modal; true when it handled it. A throw disables the modal. */
    modalKey(id: string, key: string, controls: TuiActions & { close(): void; redraw(): void }): boolean {
      const entry = modals.find((candidate) => candidate.id === id && !candidate.disabled)
      if (!entry?.modal.onKey) return false
      return guard(entry, `modal ${id} onKey`, () => entry.modal.onKey!(key, controls) === true) === true
    },

    /** The named actions, in load order (a later registration of an id replaced the earlier one). */
    actions: (): ReadonlyArray<{ id: string; title: string; description: string }> => actionEntries.map(({ id, title, description }) => ({ id, title, description })),
    hasAction: (id: string) => actionEntries.some((entry) => entry.id === id) || lists.hasProvided(id),
    /** Runs a named action; false when no extension has it. A throw is reported and the action stays. */
    runAction(id: string, actions: TuiActions): boolean {
      const entry = actionEntries.find((candidate) => candidate.id === id)
      if (!entry) return lists.runProvided(id, actions)
      guard(entry, `action ${id}`, () => entry.run(actions))
      return true
    },
    /** The extensible built-in lists (palette entries, help sections, settings rows, page sections): docs/extension-platform.md. */
    lists,
  }
}

export type ExtensionRuntime = ReturnType<typeof createExtensionRuntime>
