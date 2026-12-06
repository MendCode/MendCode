import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { CODEGRAPH_OVERVIEW } from "@mendcode/protocol/wire"
import { createCodeOverview, createIndexer, fileOverview, overviewHostCommand } from "../src"
import { project, useTempDirs } from "./helpers"

const temp = useTempDirs()
const signal = () => new AbortController().signal
const indexer = (cacheDir: string, scans: string[] = []) => createIndexer({ cacheDir, now: () => 1_700_000_000_000, onScan: (path) => scans.push(path) })

const FILES = {
  "src/hub.ts": "export function hub() { return 1 }\n",
  "src/a.ts": "import { hub } from \"./hub\"\nimport { b } from \"./b\"\nexport function a() { return hub() + b() }\n",
  "src/b.ts": "import { hub } from \"./hub\"\nexport function b() { return hub() }\n",
  "src/lonely.ts": "export const lonely = 1\n",
}

describe("the overview of a built graph", () => {
  test("files are ranked by imports, importers and crossing calls, with the links among them", async () => {
    const root = project({ root: temp(), files: FILES })
    const report = fileOverview({ graph: await indexer(temp()).graph({ cwd: root, signal: signal() }) })
    // Every connected file here is joined to the other two (an import and a call to the same file count once), so the path decides; the
    // file nothing imports or calls still holds a symbol, so it comes after them with no links.
    expect(report.files.map((file) => file.path)).toEqual(["src/a.ts", "src/b.ts", "src/hub.ts", expect.any(String)])
    expect(report.files[3]).toMatchObject({ degree: 0, imports: 0, importedBy: 0 })
    expect(report.files[0]).toEqual({ path: "src/a.ts", imports: 2, importedBy: 0, calls: 2, degree: 2, symbols: 1, topImports: ["src/b.ts", "src/hub.ts"], topImportedBy: [] })
    expect(report.files[1]).toMatchObject({ path: "src/b.ts", imports: 1, importedBy: 1, calls: 2, degree: 2, topImports: ["src/hub.ts"], topImportedBy: ["src/a.ts"] })
    expect(report.files[2]).toMatchObject({ path: "src/hub.ts", imports: 0, importedBy: 2, calls: 2, degree: 2, topImportedBy: ["src/a.ts", "src/b.ts"] })
    expect(report.edges).toEqual([[0, 1], [0, 2], [1, 2]])
    expect(report.total).toEqual({ files: 4, symbols: 4 })
    expect(report).toMatchObject({ state: "ready", omittedEdges: 0, partial: false, builtAt: 1_700_000_000_000 })
  })

  test("a project whose files never link still lists them, the most symbols first, so the galaxy is never empty next to an indexed graph", async () => {
    const root = project({ root: temp(), files: { "solo.ts": "export const a = 1\nexport const b = 2\n", "one.ts": "export const c = 3\n" } })
    const report = fileOverview({ graph: await indexer(temp()).graph({ cwd: root, signal: signal() }) })
    expect(report.files.map((file) => [file.path, file.degree, file.symbols])).toEqual([["solo.ts", 0, 2], ["one.ts", 0, 1]])
    expect(report.edges).toEqual([])
  })

  test("the reply is bounded whatever the project holds: files, edges, neighbours and path length", async () => {
    const names = Array.from({ length: 40 }, (_, index) => `m${String(index).padStart(2, "0")}`)
    const long = `${"deep/".repeat(60)}long.ts`
    const files: Record<string, string> = { [long]: `${names.map((name) => `import { ${name} } from "${"../".repeat(60)}${name}"`).join("\n")}\nexport const long = 1\n` }
    for (const name of names) files[`${name}.ts`] = `${names.filter((other) => other !== name).map((other) => `import { ${other} } from "./${other}"`).join("\n")}\nexport const ${name} = 1\n`
    const root = project({ root: temp(), files })
    const graph = await indexer(temp()).graph({ cwd: root, signal: signal() })
    expect(long.length).toBeGreaterThan(CODEGRAPH_OVERVIEW.path)
    expect(graph.files.get(long)?.imports.length).toBe(40)
    const report = fileOverview({ graph, limit: 999 })
    expect(report.files).toHaveLength(CODEGRAPH_OVERVIEW.files)
    expect(report.edges).toHaveLength(CODEGRAPH_OVERVIEW.edges)
    expect(report.omittedEdges).toBe(30 * 29 - CODEGRAPH_OVERVIEW.edges)
    for (const [from, to] of report.edges) expect(from !== to && from >= 0 && to >= 0 && from < 30 && to < 30).toBe(true)
    for (const file of report.files) {
      expect(file.path.length).toBeLessThanOrEqual(CODEGRAPH_OVERVIEW.path)
      expect(file.path.startsWith("/")).toBe(false)
      expect(file.topImports.length).toBeLessThanOrEqual(CODEGRAPH_OVERVIEW.neighbours)
      expect(file.topImportedBy.length).toBeLessThanOrEqual(CODEGRAPH_OVERVIEW.neighbours)
      expect([...file.topImports, ...file.topImportedBy]).not.toContain(long)
    }
    expect(report.files.some((file) => file.path === long)).toBe(false)
    expect(fileOverview({ graph, limit: 5 }).files).toHaveLength(5)
    expect(JSON.stringify(report).length).toBeLessThan(40_000)
  })
})

describe("codegraph.overview for a daemon", () => {
  test("the home folder and the directories above it are refused and nothing is read or written", async () => {
    const home = project({ root: temp(), files: FILES })
    const cacheDir = join(temp(), "cache")
    const scans: string[] = []
    const overview = createCodeOverview({ indexer: indexer(cacheDir, scans), home })
    expect(await overview({ directory: home, signal: signal() })).toEqual({ state: "off", reason: "not a project" })
    expect(await overview({ directory: join(home, ".."), signal: signal() })).toMatchObject({ state: "off" })
    expect(scans).toEqual([])
    expect(existsSync(cacheDir)).toBe(false)
  })

  test("a project inside the home folder is built on the request and refreshed without re-reading unchanged files", async () => {
    const home = temp()
    const root = project({ root: join(home, "app"), files: FILES })
    const cacheDir = join(temp(), "cache")
    const scans: string[] = []
    const overview = createCodeOverview({ indexer: indexer(cacheDir, scans), home })
    expect(scans).toEqual([])
    const first = await overview({ directory: root, signal: signal() })
    expect(first).toMatchObject({ state: "ready", total: { files: 4 } })
    expect(scans.sort()).toEqual(Object.keys(FILES).sort())
    expect(readdirSync(cacheDir)).toHaveLength(1)
    expect(await overview({ directory: root, signal: signal() })).toEqual(first)
    expect(scans).toHaveLength(4)
  })

  test("a failed or cancelled build is one bounded reason, never a throw", async () => {
    const root = project({ root: join(temp(), "app"), files: FILES })
    const home = temp()
    const gone = new AbortController()
    gone.abort()
    expect(await createCodeOverview({ indexer: indexer(temp()), home })({ directory: root, signal: gone.signal })).toEqual({ state: "failed", reason: "cancelled" })
    expect(await createCodeOverview({ indexer: indexer(temp()), home })({ directory: "relative/app", signal: signal() })).toEqual({ state: "failed", reason: "the directory is not an absolute path" })
    const broken = { ...indexer(temp()), graph: () => Promise.reject(new Error(`disk\n${"x".repeat(500)}`)) }
    const failed = await createCodeOverview({ indexer: broken, home })({ directory: root, signal: signal() })
    expect(failed.state).toBe("failed")
    expect(failed.state === "failed" && failed.reason.length).toBe(CODEGRAPH_OVERVIEW.reason)
    expect(failed.state === "failed" && failed.reason.startsWith("disk x")).toBe(true)
    mkdirSync(join(home, "empty"))
    expect(await createCodeOverview({ indexer: indexer(temp()), home })({ directory: join(home, "empty"), signal: signal() })).toMatchObject({ state: "ready", files: [], edges: [] })
  })
})

/** A host command that counts its own starts in `counter` (one line each) before running the real host. */
const countingHost = (counter: string) => ["sh", "-c", `echo x >> '${counter}'; exec "$0" "$@"`, ...overviewHostCommand()]
const starts = (counter: string) => (existsSync(counter) ? readFileSync(counter, "utf8").split("\n").filter(Boolean).length : 0)
/** Polls until `read` gives something that satisfies `done`; a redrawing runs behind the answer that served the old overview. */
async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = await read()
    if (done(value)) return value
    await Bun.sleep(25)
  }
  throw new Error("the overview never changed")
}

describe("the overview drawn by a process of its own", () => {
  test("a project with an index file the daemon does not hold is drawn by the host, kept while its files are unchanged, and drawn again after an edit", async () => {
    const root = project({ root: temp(), files: FILES })
    const cacheDir = temp()
    const counter = join(temp(), "starts")
    // An earlier daemon left the index file; this one holds nothing of the project.
    await indexer(cacheDir).graph({ cwd: root, signal: signal() })
    const held = indexer(cacheDir)
    let clock = 1_000
    const overview = createCodeOverview({ indexer: held, now: () => clock, freshMs: 1_000, host: { command: countingHost(counter), cacheDir, maxFiles: 1000 } })
    const first = await overview({ directory: root, signal: signal() })
    expect(first).toMatchObject({ state: "ready", total: { files: 4, symbols: 4 } })
    expect(first.state === "ready" && first.files.map((file) => file.path).slice(0, 3)).toEqual(["src/a.ts", "src/b.ts", "src/hub.ts"])
    expect(held.peek(root)).toBeUndefined()
    // Fresh: the overview kept answers and no host starts.
    expect(await overview({ directory: root, signal: signal() })).toBe(first)
    expect(starts(counter)).toBe(1)
    // Stale and the files unchanged: the same overview is served, and the host that checks it only walks.
    clock += 5_000
    expect(await overview({ directory: root, signal: signal() })).toBe(first)
    await until(async () => starts(counter), (count) => count === 2)
    await Bun.sleep(300)
    expect(await overview({ directory: root, signal: signal() })).toBe(first)
    // Stale and a file added: the answer that finds it is served after the redrawing behind the stale one.
    await Bun.write(join(root, "src/c.ts"), "import { hub } from \"./hub\"\nexport function c() { return hub() }\n")
    clock += 5_000
    await overview({ directory: root, signal: signal() })
    const second = await until(() => overview({ directory: root, signal: signal() }), (value) => value.state === "ready" && value.total.files === 5)
    expect(second).toMatchObject({ state: "ready", total: { files: 5 } })
    expect(held.peek(root)).toBeUndefined()
  })

  test("the host stops after its walk when the stamp it is given is the project's, and draws when it is not", async () => {
    const root = project({ root: temp(), files: FILES })
    const cacheDir = temp()
    await indexer(cacheDir).graph({ cwd: root, signal: signal() })
    const run = async (stamp?: string) => {
      const child = Bun.spawn(overviewHostCommand(), { stdin: new Response(JSON.stringify({ cwd: root, cacheDir, maxFiles: 1000, ...(stamp ? { stamp } : {}) })), stdout: "pipe", stderr: "ignore" })
      return JSON.parse(await new Response(child.stdout).text()) as { stamp: string; overview?: { total: { files: number } } }
    }
    const drawn = await run()
    expect(drawn.overview?.total.files).toBe(4)
    const same = await run(drawn.stamp)
    expect(same).toEqual({ stamp: drawn.stamp })
    expect((await run("another")).overview?.total.files).toBe(4)
  })

  test("a host that cannot start leaves the drawing to the daemon's own indexer", async () => {
    const root = project({ root: temp(), files: FILES })
    const cacheDir = temp()
    await indexer(cacheDir).graph({ cwd: root, signal: signal() })
    const held = indexer(cacheDir)
    const report = await createCodeOverview({ indexer: held, host: { command: ["/nonexistent/overview-host"], cacheDir, maxFiles: 1000 } })({ directory: root, signal: signal() })
    expect(report).toMatchObject({ state: "ready", total: { files: 4 } })
    expect(held.peek(root)).toBeDefined()
  })
})

describe("many requests for one project", () => {
  test("identical requests in flight share one drawing, and one that leaves does not cancel it for the rest", async () => {
    const root = project({ root: temp(), files: FILES })
    let graphs = 0
    const base = indexer(temp())
    const counted = { ...base, graph: (args: Parameters<typeof base.graph>[0]) => { graphs++; return base.graph(args) } }
    const overview = createCodeOverview({ indexer: counted })
    const leaver = new AbortController()
    const [a, b, c] = await Promise.all([overview({ directory: root, signal: signal() }), overview({ directory: root, signal: signal() }), (async () => { const pending = overview({ directory: root, signal: leaver.signal }); leaver.abort(); return pending })()])
    expect(graphs).toBe(1)
    expect(a).toMatchObject({ state: "ready", total: { files: 4 } })
    expect(b).toBe(a)
    expect(c).toEqual({ state: "failed", reason: "cancelled" })
  })

  test("a drawing nobody waits for any more is cancelled", async () => {
    const root = project({ root: temp(), files: FILES })
    let seen: AbortSignal | undefined
    const stuck = { ...indexer(temp()), graph: ({ signal: given }: { signal: AbortSignal }) => { seen = given; return new Promise<never>((_, reject) => given.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))) } } as unknown as ReturnType<typeof indexer>
    const overview = createCodeOverview({ indexer: stuck })
    const one = new AbortController(), two = new AbortController()
    const waiting = [overview({ directory: root, signal: one.signal }), overview({ directory: root, signal: two.signal })]
    one.abort()
    await Bun.sleep(10)
    expect(seen?.aborted).toBe(false)
    two.abort()
    expect(await Promise.all(waiting)).toEqual([{ state: "failed", reason: "cancelled" }, { state: "failed", reason: "cancelled" }])
    expect(seen?.aborted).toBe(true)
  })

  test("a large project is drawn by the host without a block on the loop, bounded, and then served from memory in under 50 ms", async () => {
    const root = temp()
    const files: Record<string, string> = {}
    for (let index = 0; index < 1_500; index++) files[`pkg${index % 40}/m${index}.ts`] = `${index ? `import { m${index - 1} } from "../pkg${(index - 1) % 40}/m${index - 1}"\n` : ""}import { hub } from "../hub"\nexport function m${index}() { return hub() }\n`
    files["hub.ts"] = "export function hub() { return 1 }\n"
    project({ root, files })
    const cacheDir = temp()
    const counter = join(temp(), "starts")
    await indexer(cacheDir).graph({ cwd: root, signal: signal() })
    const overview = createCodeOverview({ indexer: indexer(cacheDir), host: { command: countingHost(counter), cacheDir, maxFiles: 20_000 } })
    let worst = 0
    let last = performance.now()
    const watch = setInterval(() => { const at = performance.now(); worst = Math.max(worst, at - last - 5); last = at }, 5)
    const replies = await Promise.all([overview({ directory: root, signal: signal() }), overview({ directory: root, signal: signal() })])
    clearInterval(watch)
    // Two panels asking at once start one host; what runs here is a pipe read and a parse, never a walk or an index load.
    expect(starts(counter)).toBe(1)
    expect(replies[1]).toBe(replies[0])
    expect(worst).toBeLessThan(100)
    const report = replies[0]
    expect(report).toMatchObject({ state: "ready", total: { files: 1_501 } })
    if (report.state !== "ready") throw new Error("not ready")
    expect(report.files.length).toBeLessThanOrEqual(CODEGRAPH_OVERVIEW.files)
    expect(report.edges.length).toBeLessThanOrEqual(CODEGRAPH_OVERVIEW.edges)
    expect(JSON.stringify(report).length).toBeLessThan(40_000)
    const begun = performance.now()
    for (let again = 0; again < 20; again++) expect(await overview({ directory: root, signal: signal() })).toBe(report)
    expect((performance.now() - begun) / 20).toBeLessThan(50)
    expect(starts(counter)).toBe(1)
  })
})
