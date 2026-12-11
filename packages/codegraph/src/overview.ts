import { isAbsolute, join } from "node:path"
import { CODEGRAPH_OVERVIEW, type CodegraphOverview, type CodegraphOverviewFile } from "@mendcode/protocol/wire"
import { errorMessage } from "@mendcode/tools"
import { wiringStamp } from "./graft"
import type { Graph } from "./graph"
import type { Indexer, ProjectWalk } from "./indexer"
import { holdsHome } from "./index-gate"
import { walkProject } from "./walk"

type Ready = Extract<CodegraphOverview, { state: "ready" }>
type Counts = { path: string; imports: number; importedBy: number; calls: number; degree: number; symbols: number }

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
/** A path the reply can carry whole and a terminal can draw: within the cap and free of control characters. */
const listable = (path: string) => path.length <= CODEGRAPH_OVERVIEW.path && !/[\x00-\x1f\x7f-\x9f]/.test(path)

/**
 * The most connected files of a built graph and the links among them, then the unconnected files that hold symbols. A file's degree is the number of distinct project files it is joined to: the ones it
 * imports, the ones that import it and the ones a call crosses to (`calls` counts those calls, for the Focus line only). A link `[a, b]` means `a` imports `b` or calls into it, so languages whose
 * imports are not resolved to files (Go, Rust) still connect. One pass over the files and the call edges; the reply is bounded by
 * `CODEGRAPH_OVERVIEW` whatever the project's size.
 */
export function fileOverview({ graph, limit = CODEGRAPH_OVERVIEW.defaultFiles }: { graph: Graph; limit?: number | undefined }): Ready {
  const counts = new Map<string, Counts>()
  /** The distinct files each file is joined to. Ranking by these, not by call counts, keeps one chatty helper or a test harness from outranking the files a project hangs on. */
  const joined = new Map<string, Set<string>>()
  for (const file of graph.files.values()) {
    const importers = graph.importers.get(file.path) ?? []
    joined.set(file.path, new Set([...file.imports, ...importers].filter((path) => path !== file.path)))
    counts.set(file.path, { path: file.path, imports: file.imports.length, importedBy: importers.length, calls: 0, degree: 0, symbols: file.symbols })
  }
  /** `from\0to` for every pair of files joined by a call. */
  const callLinks = new Set<string>()
  for (const [from, targets] of graph.callees) {
    const source = graph.byId.get(from)?.path
    const own = source === undefined ? undefined : counts.get(source)
    if (!own) continue
    for (const target of targets) {
      const path = graph.byId.get(target)?.path
      const other = path === undefined || path === source ? undefined : counts.get(path)
      if (!other) continue
      own.calls++
      other.calls++
      joined.get(source!)!.add(path!)
      joined.get(path!)!.add(source!)
      callLinks.add(`${source}\0${path}`)
    }
  }
  for (const file of counts.values()) file.degree = joined.get(file.path)!.size
  // Connected files first; a project whose files barely link (scripts, a skill, docs with code) still shows its files, the ones with
  // the most symbols first, instead of an empty galaxy next to a graph that says it indexed them.
  const ranked = (a: Counts, b: Counts) => b.degree - a.degree || b.symbols - a.symbols || a.path.localeCompare(b.path)
  const count = Math.max(1, Math.min(CODEGRAPH_OVERVIEW.files, Math.floor(limit)))
  const top = [...counts.values()].filter((file) => (file.degree > 0 || file.symbols > 0) && listable(file.path)).sort(ranked).slice(0, count)
  const neighbours = (paths: readonly string[]) => paths.flatMap((path) => (listable(path) && counts.has(path) ? [counts.get(path)!] : [])).sort(ranked).slice(0, CODEGRAPH_OVERVIEW.neighbours).map((file) => file.path)
  const files = top.map((file): CodegraphOverviewFile => ({
    ...file,
    topImports: neighbours(graph.files.get(file.path)?.imports ?? []),
    topImportedBy: neighbours(graph.importers.get(file.path) ?? []),
  }))
  const at = new Map(files.map((file, index) => [file.path, index]))
  const edges: Array<[number, number]> = []
  let omittedEdges = 0
  files.forEach((file, from) => {
    const imported = new Set(graph.files.get(file.path)?.imports ?? [])
    files.forEach((other, to) => {
      if (to === from || !(imported.has(other.path) || callLinks.has(`${file.path}\0${other.path}`))) return
      if (edges.length < CODEGRAPH_OVERVIEW.edges) edges.push([from, at.get(other.path)!])
      else omittedEdges++
    })
  })
  return { state: "ready", files, edges, total: { files: graph.files.size, symbols: graph.nodes.length }, omittedEdges, partial: graph.partial, builtAt: graph.builtAt }
}

export type CodeOverview = (args: { directory: string; limit?: number | undefined; signal: AbortSignal }) => Promise<CodegraphOverview>

/** What the overview host is asked: one project, the cache folder its index lives in, the overview's size and the walk's cap, and the stamp of the overview the daemon already holds. */
export type OverviewRequest = { cwd: string; cacheDir: string; limit?: number | undefined; maxFiles?: number | undefined; scope?: readonly string[] | undefined; stamp?: string | undefined }
/** The host's one line: the stamp of the project's files, and the overview unless that stamp is the one it was given (then the held overview stands). */
export type OverviewReply = { stamp: string; overview?: Ready }
/** How a daemon starts the overview host (`overviewHostCommand`) and what it tells it. */
export type OverviewHost = { command: string[]; cacheDir: string; maxFiles: number; /** One project's own cap and `/graph scope`, as the daemon's indexer walks it. */ walk?: ((cwd: string) => ProjectWalk) | undefined }
/** Projects whose last overview is kept for a repeat request. */
const DRAWN_KEPT = 16
/** An overview younger than this is served as it is; an older one is served too and redrawn in the background, once. */
export const OVERVIEW_FRESH_MS = 15_000
/** A host that has not answered in this long is killed; the held overview stays. */
const HOST_LIMIT_MS = 120_000
const BUNFS = /^(\/\$bunfs\/|[A-Za-z]:[\\/]~BUN[\\/])/

/** The command line of the overview host: the binary itself when compiled, `overview-host.ts` under the same runtime from source. */
export function overviewHostCommand(main = Bun.main, executable = process.execPath): string[] {
  return BUNFS.test(main) ? [executable, "__codegraph-overview"] : [executable, join(import.meta.dir, "overview-host.ts")]
}

/** The project's files as one walk sees them (paths, sizes, times), its workspace packages and its graft wiring, as one hash. */
export async function walkStamp(cwd: string, maxFiles: number, signal: AbortSignal, scope?: readonly string[]): Promise<string> {
  const [walk, wiring] = await Promise.all([walkProject({ cwd, signal, maxFiles, scope }), wiringStamp(cwd)])
  const hash = new Bun.CryptoHasher("sha1")
  for (const [path, file] of walk.files) hash.update(`${path}\0${file.size}\0${file.mtimeMs}\0${file.ctimeMs}\n`)
  hash.update(`${walk.partial}\0${JSON.stringify(walk.packages)}\0${wiring?.key ?? ""}`)
  return hash.digest("hex")
}

/** Runs the overview host for one request and reads its one line; rejects when it cannot start, fails, is cancelled or outlasts `HOST_LIMIT_MS`. The host walks the project, so the daemon's loop never does. */
async function hostedOverview(input: { command: string[]; request: OverviewRequest; signal: AbortSignal }): Promise<OverviewReply> {
  const child = Bun.spawn(input.command, { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: process.env })
  const kill = () => child.kill()
  const limit = setTimeout(kill, HOST_LIMIT_MS)
  limit.unref?.()
  input.signal.addEventListener("abort", kill, { once: true })
  try {
    const ignore = () => {}
    try {
      const written = child.stdin.write(JSON.stringify(input.request))
      if (written instanceof Promise) written.catch(ignore)
      Promise.resolve(child.stdin.end()).catch(ignore)
    } catch { /* A host that could not start broke the pipe; the read below fails on its own. */ }
    const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
    if (input.signal.aborted) throw new DOMException("aborted", "AbortError")
    if (code !== 0) throw new Error(`the code graph overview host exited with ${code}`)
    const reply = JSON.parse(text) as Partial<OverviewReply>
    if (typeof reply.stamp !== "string" || (reply.overview !== undefined && reply.overview.state !== "ready")) throw new Error("the code graph overview host gave no overview")
    return reply as OverviewReply
  } finally {
    clearTimeout(limit)
    input.signal.removeEventListener("abort", kill)
  }
}

type Drawn = { stamp: string | undefined; overview: Ready; at: number }
type Flight = { promise: Promise<CodegraphOverview>; controller: AbortController; waiters: number }
const cancelled: CodegraphOverview = { state: "failed", reason: "cancelled" }

/**
 * `codegraph.overview` for a daemon: an explicit request for the code graph of `directory`, so it builds or refreshes the index like a
 * graph tool does, and like them refuses the home folder and the directories above it without reading anything.
 *
 * What keeps the daemon's loop free when the panel asks often: identical requests in flight share one drawing; the last overview of a
 * project is served from memory (at once while fresh, and again after `freshMs` with one redrawing in the background); and the hosted
 * drawing walks the project in its own process, so no walk runs on the daemon's loop.
 */
export function createCodeOverview({ indexer, home, host, now = Date.now, freshMs = OVERVIEW_FRESH_MS }: { indexer: Indexer; home?: string | undefined; host?: OverviewHost | undefined; now?: (() => number) | undefined; freshMs?: number | undefined }): CodeOverview {
  /** The last overview of each project, with the stamp of the files it was drawn from; bounded, a few KB each. */
  const drawn = new Map<string, Drawn>()
  const flights = new Map<string, Flight>()

  async function draw({ directory, limit, signal, known }: { directory: string; limit: number | undefined; signal: AbortSignal; known: Drawn | undefined }): Promise<Drawn> {
    const here = async (): Promise<Drawn> => ({ stamp: undefined, overview: fileOverview({ graph: await indexer.graph({ cwd: directory, signal }), limit }), at: now() })
    // A graph this process already holds (the graph tools use it), or a first build (its progress is shown): drawn here.
    if (!host || indexer.peek(directory) || indexer.progress(directory) || !await Bun.file(indexer.cachePath(directory)).exists()) return here()
    // Otherwise the panel is all that asks: a host process loads the index, refreshes it and draws it, so the daemon never holds a
    // project's whole graph (tens of MB, and the allocator keeps the pages) to show two dozen files. The same files on disk as at
    // the last drawing, and the same wiring, give the same overview: the host says so after walking, without loading the index.
    try {
      const own = host.walk?.(directory)
      const reply = await hostedOverview({ command: host.command, request: { cwd: directory, cacheDir: host.cacheDir, limit, maxFiles: own?.maxFiles ?? host.maxFiles, ...(own?.scope?.length ? { scope: own.scope } : {}), ...(known?.stamp ? { stamp: known.stamp } : {}) }, signal })
      if (reply.overview) return { stamp: reply.stamp, overview: reply.overview, at: now() }
      if (known && known.stamp === reply.stamp) return { ...known, at: now() }
      throw new Error("the code graph overview host answered for a drawing it was not given")
    } catch (error) {
      if (signal.aborted) throw error
      // A host that could not start or failed: drawn here, as before there was one.
      return here()
    }
  }

  /** The one drawing of `key` in flight, started if there is none. A failed drawing drops what was kept, so the next request says why. */
  function flight(key: string, args: { directory: string; limit: number | undefined }): Flight {
    const running = flights.get(key)
    if (running && !running.controller.signal.aborted) return running
    const controller = new AbortController()
    const promise = draw({ ...args, signal: controller.signal, known: drawn.get(key) }).then(
      (result): CodegraphOverview => {
        drawn.delete(key)
        drawn.set(key, result)
        if (drawn.size > DRAWN_KEPT) drawn.delete(drawn.keys().next().value!)
        return result.overview
      },
      (error): CodegraphOverview => {
        drawn.delete(key)
        if (error instanceof DOMException && error.name === "AbortError") return cancelled
        return { state: "failed", reason: clip(errorMessage(error).replace(/[\x00-\x1f\x7f-\x9f]+/g, " ").trim() || "unknown error", CODEGRAPH_OVERVIEW.reason) }
      },
    ).finally(() => { if (flights.get(key) === started) flights.delete(key) })
    const started: Flight = { promise, controller, waiters: 0 }
    flights.set(key, started)
    return started
  }

  /** Waits for a shared drawing; it is cancelled only when every request that waits for it has gone. */
  function wait(shared: Flight, signal: AbortSignal): Promise<CodegraphOverview> {
    if (signal.aborted) return Promise.resolve(cancelled)
    shared.waiters++
    return new Promise<CodegraphOverview>((resolve) => {
      const onAbort = () => {
        resolve(cancelled)
        if (--shared.waiters === 0) shared.controller.abort()
      }
      signal.addEventListener("abort", onAbort, { once: true })
      void shared.promise.then((result) => {
        if (signal.aborted) return
        signal.removeEventListener("abort", onAbort)
        shared.waiters--
        resolve(result)
      })
    })
  }

  return async ({ directory, limit, signal }) => {
    if (!isAbsolute(directory)) return { state: "failed", reason: "the directory is not an absolute path" }
    // The reason is short on purpose: the panel's row is about 50 cells and says `Code graph is off here · not a project`.
    if (holdsHome(directory, home)) return { state: "off", reason: "not a project" }
    const key = `${directory}\0${limit ?? ""}`
    const known = drawn.get(key)
    if (known) {
      if (now() - known.at >= freshMs) flight(key, { directory, limit })
      return known.overview
    }
    return wait(flight(key, { directory, limit }), signal)
  }
}
