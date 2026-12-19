import { TRANSCRIPT_ITEMS, TRANSCRIPT_SEPARATOR_ROWS, TRANSCRIPT_SEPARATORS, VIEW_BUDGET_MS, VIEW_MAX_STRIKES, VIEW_SLOTS, type CustomSlotOptions, type ViewSlot, type ViewSlotInfo } from "@mendcode/extension-api/views"
import type { Line, Span } from "../ui/theme"
import { clip, fit } from "../view/deck"
import type { CustomResult, PlanParts, ViewCallOptions, ViewEnvValues, ViewHit } from "../view/views"
import { textWidth } from "../view/wrap"
import { clean, themeSpan } from "./sanitize"
import type { OptionColors } from "../view/option-colors"

/**
 * The custom half of the view-slot contract (docs/views.md): registered views, their circuit breaker, time budget,
 * output validation and memo. Loaded with the extension runtime, never in a terminal without extensions.
 *
 * A view is ordinary extension code running in this process with the user's privileges; there is no sandbox. What the
 * registry guarantees is that its faults never reach a frame: a throw, a promise, malformed output or a call over the
 * budget counts as a strike and that frame uses the built-in; the third strike stops calling the view until it is reset
 * or reloaded. A call cannot be interrupted while it runs, so the budget bounds a view across frames, not within one.
 */

/** `sidebar:<id>`: a section an extension adds to the left list (`sidebarSections`); it needs no definition, any id is a slot. */
export const SIDEBAR_SECTION = /^sidebar:[A-Za-z0-9_-]{1,32}$/
const SIDEBAR_SECTION_INFO: ViewSlotInfo = { label: "A section of the left session list, placed by sidebarSections", actions: [], kind: "chrome", maxRows: 40 }
const MEMO_LIMIT = 256
/** A memoised "the view had no opinion": the built-in draws and the view is not asked again for the same input. */
const NONE = null

export type ViewEntry = {
  owner: string
  /** A built-in slot or an extension's own (`ext:name`). */
  slot: string
  render: (input: never) => unknown
  /** The old `api.view("slashMenu", ...)` registration. */
  legacy: boolean
  /** What the view declared it draws itself (`handles` of `api.view`); the terminal draws the rest (docs/views.md). */
  handles: readonly string[]
  /** `optionColors` of the view (approval and question only): recolours the terminal's option block. */
  optionColors?: OptionColors | undefined
  /** The breaker opened: the view is not called until it is reset or reloaded. */
  disabled: boolean
  strikes: number
  calls: number
  totalMs: number
  lastError?: string
  memo: Map<string, CustomResult | typeof NONE>
}

export type ViewStatus = { slot: string; owner: string; legacy: boolean; tripped: boolean; strikes: number; calls: number; avgMs: number; lastError?: string; /** A legacy hook (`@slot:<name>`, `@tool:<name>`, `@message:<role>`) and the view slot that draws the same part of the screen, when it has one. */ aliasOf?: string }

export type ViewRegistryOptions = {
  /** One notice, raised when a breaker opens. */
  problem(owner: string, message: string): void
  /** A view was added, removed, tripped or reset: cached rows that used it are stale. */
  changed(): void
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 160)

function freeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) freeze(child)
  }
  return value
}

/** A result the caller may reorder or trim without touching what the memo holds. */
const copy = (result: CustomResult | typeof NONE): CustomResult | undefined => (result === NONE ? undefined : "lines" in result ? { lines: result.lines.slice(), hits: result.hits } : result)

/** FNV-1a over the string: a short memo key for an input that has no explicit key. */
function hash(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(36)
}

/** One output row as theme spans plus the hit regions its spans name. Anything but spans is a bug in the view. */
function convertLine(slot: string, info: ViewSlotInfo, raw: unknown, row: number, width: number, hits: ViewHit[] | undefined, validArg: ViewCallOptions["validArg"]): Line {
  if (!Array.isArray(raw)) throw new TypeError("a line must be an array of spans")
  const spans: Span[] = []
  let col = 0
  for (const item of raw) {
    const span = themeSpan(item)
    if (!span) throw new TypeError("a span must be an object")
    const { action, arg } = item as { action?: unknown; arg?: unknown }
    if (action !== undefined) {
      if (!hits) throw new TypeError(`${slot} spans cannot carry actions`)
      if (typeof action !== "string" || !info.actions.includes(action)) throw new TypeError(`unknown action ${JSON.stringify(action)} for ${slot} (allowed: ${info.actions.join(", ") || "none"})`)
      if (arg !== undefined && typeof arg !== "string" && typeof arg !== "number") throw new TypeError("arg must be a string or a number")
      if (!validArg(action, arg as string | number | undefined)) throw new RangeError(`${slot}: ${action} cannot target ${JSON.stringify(arg)}`)
      const cells = textWidth(span.text)
      if (cells > 0 && col < width) hits.push({ row, from: col, to: Math.min(width, col + cells), action, ...(arg !== undefined ? { arg: arg as string | number } : {}) })
    }
    col += textWidth(span.text)
    spans.push(span)
  }
  return spans
}

/** The hooks older extensions use, kept in the same registry under alias names. */
export type LegacyKind = "slot" | "tool" | "message"
/** The view slot that draws the same part of the screen as a legacy hook (docs/extension-platform.md, "Two ways to draw"). */
const ALIAS_OF: Readonly<Record<string, string>> = {
  "@slot:header.replace": "topbar", "@slot:footer.replace": "footer", "@slot:footer.left": "footer", "@slot:footer.right": "footer", "@slot:welcome.replace": "home",
  "@message:user": "message.user", "@message:assistant": "message.assistant",
}
const aliasOf = (alias: string) => ALIAS_OF[alias] ?? (alias.startsWith("@tool:") ? "tool.card" : undefined)

export function createViewRegistry(options: ViewRegistryOptions) {
  const entries: ViewEntry[] = []
  /** The legacy hooks (`api.slot`, `api.renderTool`, `api.renderMessage`): the same registry, their own call rules, each with its alias name. */
  const hooks: Record<LegacyKind, Array<{ owner: string; disabled: boolean }>> = { slot: [], tool: [], message: [] }
  const aliases = new WeakMap<object, string>()
  /** Slots extensions defined (`api.defineSlot`), by name; the first definition of a name stands. */
  const custom = new Map<string, { owner: string; info: ViewSlotInfo }>()
  const infoOf = (slot: string): ViewSlotInfo | undefined => (Object.hasOwn(VIEW_SLOTS, slot) ? VIEW_SLOTS[slot as ViewSlot] : SIDEBAR_SECTION.test(slot) ? SIDEBAR_SECTION_INFO : custom.get(slot)?.info)
  const top = (slot: string) => entries.findLast((entry) => entry.slot === slot && !entry.disabled)

  function strike(entry: ViewEntry, reason: string) {
    entry.strikes++
    entry.lastError = reason
    if (entry.strikes < VIEW_MAX_STRIKES) return
    entry.disabled = true
    entry.memo.clear()
    options.problem(entry.owner, `view ${entry.slot} stopped after ${entry.strikes} faults (${reason}); the built-in is drawing again`)
    options.changed()
  }

  function lines(slot: string, raw: unknown, env: ViewEnvValues, validArg: ViewCallOptions["validArg"], model?: unknown): { lines: Line[]; hits: ViewHit[] } {
    if (!Array.isArray(raw)) throw new TypeError(`expected lines or undefined, got ${typeof raw}`)
    const info = infoOf(slot)
    if (!info) throw new TypeError(`${slot} is not a defined slot`)
    const cap = Math.max(0, Math.min(info.maxRows, env.height))
    const hits: ViewHit[] = []
    const out = raw.slice(0, cap).map((line, row) => {
      const spans = convertLine(slot, info, line, row, env.width, hits, validArg)
      return info.kind === "chrome" ? fit(spans, env.width) : clip(spans, env.width)
    })
    // The typed text is the terminal's: a view restyles each row and may not change, drop or add a character.
    if (slot === "prompt.body") {
      const rows = (model as { rows: ReadonlyArray<{ text: string }> }).rows
      if (raw.length !== rows.length) throw new RangeError(`prompt.body returns one line per row (${rows.length}), got ${raw.length}`)
      raw.forEach((line, row) => {
        if ((line as Array<{ text?: unknown }>).map((span) => (typeof span.text === "string" ? clean(span.text) : "")).join("") !== rows[row]!.text) throw new RangeError(`prompt.body row ${row} must hold exactly the typed text`)
      })
    }
    return { lines: out, hits }
  }

  /** `prompt.frame`: rows above and below the prompt and the cells around each prompt row. */
  function frame(raw: unknown, env: ViewEnvValues) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new TypeError("prompt.frame returns { top, bottom, left?, right? }")
    const source = raw as Record<string, unknown>
    const rows = (name: "top" | "bottom") => {
      const value = source[name]
      if (!Array.isArray(value)) throw new TypeError(`${name} must be an array of lines`)
      if (value.length > VIEW_SLOTS["prompt.frame"].maxRows) throw new RangeError(`${name} may have at most ${VIEW_SLOTS["prompt.frame"].maxRows} rows`)
      return value.map((line, row) => fit(convertLine("prompt.frame", VIEW_SLOTS["prompt.frame"], line, row, env.width, undefined, () => false), env.width))
    }
    const side = (name: "left" | "right"): Line => {
      if (source[name] === undefined) return []
      const spans = convertLine("prompt.frame", VIEW_SLOTS["prompt.frame"], source[name], 0, env.width, undefined, () => false)
      if (spans.reduce((sum, span) => sum + textWidth(span.text), 0) > Math.floor(env.width / 4)) throw new RangeError(`${name} may take at most a quarter of the width`)
      return spans
    }
    return { top: rows("top"), bottom: rows("bottom"), left: side("left"), right: side("right") }
  }

  /** `transcript`: ids to hide, an order and the rows above some blocks. Ids are cut to a block's worth, rows to the separator limits. */
  function plan(raw: unknown, env: ViewEnvValues): PlanParts {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new TypeError("transcript returns { order?, hide?, before? }")
    const source = raw as Record<string, unknown>
    const ids = (name: "order" | "hide"): string[] => {
      const value = source[name]
      if (value === undefined) return []
      if (!Array.isArray(value) || value.length > TRANSCRIPT_ITEMS || value.some((id) => typeof id !== "string")) throw new TypeError(`${name} must be an array of at most ${TRANSCRIPT_ITEMS} item ids`)
      return value as string[]
    }
    const before: Record<string, Line[]> = {}
    const given = source.before
    if (given !== undefined) {
      if (typeof given !== "object" || given === null || Array.isArray(given)) throw new TypeError("before must map an item id to rows")
      const entries = Object.entries(given)
      if (entries.length > TRANSCRIPT_SEPARATORS) throw new RangeError(`before may have at most ${TRANSCRIPT_SEPARATORS} separators`)
      for (const [id, rows] of entries) {
        if (!Array.isArray(rows) || rows.length > TRANSCRIPT_SEPARATOR_ROWS) throw new RangeError(`a separator may have at most ${TRANSCRIPT_SEPARATOR_ROWS} rows`)
        before[id] = rows.map((line, row) => clip(convertLine("transcript", VIEW_SLOTS.transcript, line, row, env.width, undefined, () => false), env.width))
      }
    }
    return { order: ids("order"), hide: ids("hide"), before }
  }

  function call(slot: string, model: unknown, env: ViewEnvValues, opts: ViewCallOptions): CustomResult | undefined {
    const entry = top(slot)
    if (!entry) return undefined
    // Finished transcript items are remembered on their model alone (a view must not depend on time there); other slots on the clock too.
    const memoize = opts.memo !== "none"
    const memoKey = memoize ? `${opts.id ?? ""}|${env.width}x${env.height}|${env.ascii ? "a" : "u"}|${env.theme.name}|${hash(JSON.stringify(model))}${opts.memo === "static" ? "" : `|${env.now}`}` : ""
    if (memoize && entry.memo.has(memoKey)) {
      const kept = entry.memo.get(memoKey)!
      entry.memo.delete(memoKey)
      entry.memo.set(memoKey, kept)
      return copy(kept)
    }
    let input: unknown
    try {
      input = freeze(structuredClone({ ...(opts.prepare ? (opts.prepare(model as never) as object) : (model as object)), width: env.width, height: env.height, theme: env.theme, ascii: env.ascii, now: env.now }))
    } catch (error) {
      // The terminal could not build the view's input: not the view's fault, so no strike; the built-in draws.
      entry.lastError = `input not serialisable: ${message(error)}`
      return undefined
    }
    const started = performance.now()
    let raw: unknown
    try {
      raw = entry.render(input as never)
    } catch (error) {
      strike(entry, `threw: ${message(error)}`)
      return undefined
    }
    const elapsed = performance.now() - started
    if (raw && typeof (raw as { then?: unknown }).then === "function") {
      void Promise.resolve(raw).catch(() => {})
      strike(entry, "returned a promise (views are synchronous)")
      return undefined
    }
    entry.calls++
    entry.totalMs += elapsed
    // The first call of a view pays for compiling it; later ones must fit the budget.
    if (entry.calls > 1 && elapsed > VIEW_BUDGET_MS) {
      strike(entry, `over budget: ${elapsed.toFixed(1)} ms of ${VIEW_BUDGET_MS} ms`)
      return undefined
    }
    let result: CustomResult | typeof NONE
    try {
      result = raw === undefined ? NONE : slot === "prompt.frame" ? { frame: frame(raw, env) } : slot === "transcript" ? { plan: plan(raw, env) } : lines(slot, raw, env, opts.validArg, model)
    } catch (error) {
      strike(entry, `invalid output: ${message(error)}`)
      return undefined
    }
    if (memoize) {
      entry.memo.set(memoKey, result)
      if (entry.memo.size > MEMO_LIMIT) entry.memo.delete(entry.memo.keys().next().value!)
    }
    return copy(result)
  }

  return {
    /** An extension's own slot: false (nothing changes) when another extension already defined the name. */
    define(owner: string, slot: string, slotOptions: CustomSlotOptions): boolean {
      if (custom.has(slot)) return custom.get(slot)!.owner === owner
      custom.set(slot, { owner, info: { label: slotOptions.label, actions: slotOptions.actions ?? [], kind: slotOptions.kind ?? "block", maxRows: Math.max(1, Math.min(200, Math.floor(slotOptions.maxRows ?? 40))) } })
      options.changed()
      return true
    },
    definitions: () => [...custom].map(([name, { owner, info }]) => ({ name, owner, label: info.label, kind: info.kind, maxRows: info.maxRows, actions: info.actions })),
    isDefined: (slot: string) => infoOf(slot) !== undefined,
    register(owner: string, slot: string, render: (input: never) => unknown, legacy = false, handles: readonly string[] = [], optionColors?: OptionColors) {
      entries.push({ owner, slot, render, legacy, handles, optionColors, disabled: false, strikes: 0, calls: 0, totalMs: 0, memo: new Map() })
      options.changed()
    },
    /** Whether the view answering for `slot` declared that it draws `part` of its model itself. */
    handles(slot: string, part: string): boolean {
      return top(slot)?.handles.includes(part) === true
    },
    /** The option-block colours the view answering for `slot` asked for. */
    optionColors: (slot: string): OptionColors | undefined => top(slot)?.optionColors,
    /** Whether a view that is not tripped answers for the slot. */
    has: (slot: string) => top(slot) !== undefined,
    /** The `sidebar:<id>` sections views registered, once each, in registration order. */
    sidebarSections: (): string[] => [...new Set(entries.filter((entry) => !entry.disabled && SIDEBAR_SECTION.test(entry.slot)).map((entry) => entry.slot))],
    call,
    /** Registers a legacy hook under `@<kind>:<key>`; the entry stays the caller's object, and `list(kind)` is the live list the caller draws from. */
    add<T extends { owner: string; disabled: boolean }>(kind: LegacyKind, key: string, entry: T): T {
      aliases.set(entry, `@${kind}:${key}`)
      hooks[kind].push(entry)
      return entry
    },
    list: <T extends { owner: string; disabled: boolean }>(kind: LegacyKind): T[] => hooks[kind] as T[],
    status(): ViewStatus[] {
      const old = (["slot", "tool", "message"] as const).flatMap((kind) => hooks[kind].map((entry): ViewStatus => {
        const slot = aliases.get(entry)!
        const alias = aliasOf(slot)
        return { slot, owner: entry.owner, legacy: true, tripped: entry.disabled, strikes: entry.disabled ? 1 : 0, calls: 0, avgMs: 0, ...(alias ? { aliasOf: alias } : {}) }
      }))
      return [...old, ...entries.map((entry) => ({ slot: entry.slot, owner: entry.owner, legacy: entry.legacy, tripped: entry.disabled, strikes: entry.strikes, calls: entry.calls, avgMs: entry.calls ? entry.totalMs / entry.calls : 0, ...(entry.lastError ? { lastError: entry.lastError } : {}) }))]
    },
    /** Clears a slot's strikes, last error and memo and closes its breaker. */
    reset(slot: string) {
      for (const list of Object.values(hooks)) for (const entry of list) if (aliases.get(entry) === slot) entry.disabled = false
      for (const entry of entries) if (entry.slot === slot) Object.assign(entry, { disabled: false, strikes: 0, calls: 0, totalMs: 0, lastError: undefined, memo: new Map() })
      options.changed()
    },
    removeOwner(owner: string) {
      for (const [name, definition] of custom) if (definition.owner === owner) custom.delete(name)
      for (let index = entries.length - 1; index >= 0; index--) if (entries[index]!.owner === owner) entries.splice(index, 1)
      for (const list of Object.values(hooks)) for (let index = list.length - 1; index >= 0; index--) if (list[index]!.owner === owner) list.splice(index, 1)
    },
    clear() {
      entries.length = 0
      for (const list of Object.values(hooks)) list.length = 0
      custom.clear()
    },
    get size() {
      return entries.length + hooks.slot.length + hooks.tool.length + hooks.message.length
    },
  }
}

export type ViewRegistry = ReturnType<typeof createViewRegistry>
