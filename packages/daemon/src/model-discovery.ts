import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"
import type { ModelInfo } from "@mendcode/protocol"

/**
 * Keeps every model list current by itself (docs/connect.md#new-models): a provider's new model shows in /model and `mendcode models`
 * without the user asking, and the terminal says so once. One sweep a while after start, then one an hour; a sweep that failed is
 * tried again sooner, doubling the wait each time. Nothing runs on the way to the first frame, and there is never more than one timer.
 *
 * A sweep asks the ChatGPT subscription for its list (the catalog's own ETag makes an unchanged list a 304) and refreshes each API
 * provider whose list is the provider's own and older than PROVIDER_TTL_MS. A list the user wrote by hand is never replaced.
 */

/** The first sweep waits this long after start: never on the way to the first frame or the first turn. */
export const DISCOVERY_START_DELAY_MS = 60_000
export const DISCOVERY_SWEEP_MS = 3_600_000
/** After a failed sweep the next one comes after this, doubled for each failure in a row, never later than the normal sweep. */
export const DISCOVERY_RETRY_MS = 120_000
/** An API provider's list is asked again when it is older than this. */
export const PROVIDER_TTL_MS = 6 * 3_600_000
/** More new models than this at once are said as a count with the first names. */
const NAMED_AT_MOST = 3
/** The ids remembered per provider: a provider listing more is remembered by its first ones (a new id beyond them is not announced). */
const KNOWN_PER_PROVIDER = 2_000
const FILE = "known-models.json"

export type DiscoverySource = {
  /** A name for the log. */
  name: string
  /** Asks now; resolves `false` (or rejects) when the provider could not be asked. */
  refresh(): Promise<boolean>
}

type Known = { providers: Record<string, string[]>; pending: Array<{ id: string; name: string }> }

export type ModelDiscoveryOptions = {
  /** Whether the daemon is stopping: then no source is asked and nothing is read, also when this part finished loading after that. */
  stopping?: () => boolean
  dir: string
  /** The sources to ask on this sweep; read on every sweep so a login or a provider added later is included. */
  sources(): readonly DiscoverySource[]
  /** Every model the catalog lists now. */
  models(): readonly ModelInfo[]
  /** Says one line in every open terminal, with `/model` as its action. */
  notify(text: string): void
  log?(message: string): void
  now?(): number
  setTimer?(ms: number, run: () => void): { cancel(): void }
}

/** The provider a model belongs to: its `provider`, else the part before `:` or `/`, else the ChatGPT subscription. */
const providerOf = (model: ModelInfo) => model.provider ?? (/^([\w.-]+)[:/]/.exec(model.id)?.[1] ?? "chatgpt")

/** The one line a terminal shows for new models. */
export function newModelsNotice(models: ReadonlyArray<{ id: string; name: string }>): string {
  // The first ones by name, so two releases of the same size are two notices (a terminal shows one notice once).
  if (models.length > NAMED_AT_MOST) return `${models.length} new models available: ${models.slice(0, NAMED_AT_MOST - 1).map((model) => model.name || model.id).join(", ")} and ${models.length - NAMED_AT_MOST + 1} more · /model to use them`
  return `New model${models.length === 1 ? "" : "s"} available: ${models.map((model) => model.name || model.id).join(", ")} · /model to use ${models.length === 1 ? "it" : "them"}`
}

export function createModelDiscovery(options: ModelDiscoveryOptions) {
  const file = path.join(options.dir, FILE)
  const now = options.now ?? Date.now
  const setTimer = options.setTimer ?? ((ms: number, run: () => void) => {
    const handle = setTimeout(run, ms)
    handle.unref?.()
    return { cancel: () => clearTimeout(handle) }
  })
  let timer: { cancel(): void } | undefined
  let sweeping: Promise<string[]> | undefined
  let failures = 0
  let ended = false
  /** Stopped, or made by a load that ended after the daemon began to stop: nobody could call `stop` on this one. */
  const stopped = () => ended || options.stopping?.() === true

  function read(): Known | undefined {
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<Known>
      if (!raw.providers || typeof raw.providers !== "object") return undefined
      return { providers: raw.providers, pending: Array.isArray(raw.pending) ? raw.pending.filter((entry) => typeof entry?.id === "string").slice(0, 50) : [] }
    } catch {
      return undefined
    }
  }

  function save(known: Known) {
    mkdirSync(options.dir, { recursive: true })
    const temp = `${file}.${process.pid}.tmp`
    writeFileSync(temp, `${JSON.stringify(known)}\n`, { mode: 0o600 })
    renameSync(temp, file)
  }

  /**
   * Compares the catalog with what was seen before and keeps the new ids to be said. The first look only remembers; a provider seen
   * for the first time (a login or key just added) is remembered without a notice, so connecting a provider never announces its whole list.
   */
  function observe(): Array<{ id: string; name: string }> {
    const before = read()
    const grouped = new Map<string, ModelInfo[]>()
    for (const model of options.models()) grouped.set(providerOf(model), [...grouped.get(providerOf(model)) ?? [], model])
    const providers: Record<string, string[]> = { ...before?.providers }
    const found: Array<{ id: string; name: string }> = []
    for (const [provider, models] of grouped) {
      const seen = before?.providers[provider]
      if (seen) for (const model of models) if (!seen.includes(model.id)) found.push({ id: model.id, name: model.name })
      providers[provider] = [...new Set([...(seen ?? []), ...models.map((model) => model.id)])].slice(0, KNOWN_PER_PROVIDER)
    }
    const pending = [...(before?.pending ?? []), ...found.filter((model) => !before?.pending.some((entry) => entry.id === model.id))]
    if (!before || found.length || Object.keys(providers).length !== Object.keys(before.providers).length || Object.entries(providers).some(([key, ids]) => ids.length !== before.providers[key]?.length)) save({ providers, pending })
    return found
  }

  /** Resolves with the names of the sources that could not be asked: the timer only waits less, an explicit refresh says so. */
  async function sweep(): Promise<string[]> {
    const failed: string[] = []
    if (stopped()) return failed
    for (const source of options.sources()) {
      const ok = await source.refresh().catch((error: unknown) => {
        options.log?.(`${source.name} model list not refreshed: ${error instanceof Error ? error.message : String(error)}`)
        return false
      })
      if (!ok) failed.push(source.name)
      // Stopped meanwhile: what the catalog reads may be closed already.
      if (stopped()) return failed
    }
    const found = observe()
    if (found.length) {
      options.log?.(`new models: ${found.map((model) => model.id).join(", ")}`)
      options.notify(newModelsNotice(found))
    }
    failures = failed.length ? failures + 1 : 0
    return failed
  }

  function arm(ms: number) {
    if (stopped()) return
    timer?.cancel()
    timer = setTimer(ms, () => {
      timer = undefined
      // A terminal can host the daemon: what fails here is a line in the log, never its crash screen.
      void run().catch((error: unknown) => {
        failures += 1
        options.log?.(`model lists not refreshed: ${error instanceof Error ? error.message : String(error)}`)
      }).finally(() => arm(failures ? Math.min(DISCOVERY_SWEEP_MS, DISCOVERY_RETRY_MS * 2 ** (failures - 1)) : DISCOVERY_SWEEP_MS))
    })
  }

  /** One sweep at a time: a sweep asked while one runs waits for it. */
  const run = () => (sweeping ??= sweep().finally(() => { sweeping = undefined }))

  return {
    /** Arms the first sweep DISCOVERY_START_DELAY_MS from now; the daemon calls it once. */
    start(delayMs = DISCOVERY_START_DELAY_MS) {
      if (!timer && !stopped()) arm(delayMs)
    },
    stop() {
      ended = true
      timer?.cancel()
    },
    /** A sweep now (`mendcode models --refresh`), with the sources that failed; the hourly one carries on after it. */
    refresh: run,
    /**
     * The new models no terminal was told of yet, said now and then forgotten: called when a terminal lists the models (it does at
     * start and on /model), so a model found while no terminal was open is still said once.
     */
    flush() {
      // A refresh the daemon's stop cut short comes here too: what is unsaid stays for the next start.
      if (stopped()) return
      const known = read()
      if (!known?.pending.length) return
      save({ providers: known.providers, pending: [] })
      options.notify(newModelsNotice(known.pending))
    },
    /** For tests and the log: the failures in a row of the last sweeps. */
    failures: () => failures,
  }
}
export type ModelDiscovery = ReturnType<typeof createModelDiscovery>
