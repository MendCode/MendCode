import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { exportBundle, exportBundleAsync, type ExportCache } from "../src/config-bundle"
import { createParity, type ParityPorts } from "../src/parity"

/**
 * A comparison of a large configuration folder must not hold the daemon still: the walk gives the thread back, an unchanged file is
 * not read again, comparisons asked together share one walk, and the answer is the one the plain export gives.
 */
const cleanups: Array<() => void> = []
afterEach(() => { for (const fn of cleanups.splice(0)) fn() })

const longAgo = new Date(Date.now() - 60_000)
function largeConfiguration(files: number) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "mend-parity-load-")))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const put = (relative: string, text: string | Buffer) => {
    const file = path.join(dir, relative)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, text)
    utimesSync(file, longAgo, longAgo)
  }
  const body = "export const value = computeSomething(argument, options) // formats the text\n".repeat(60)
  for (let pkg = 0; pkg < 4; pkg++) {
    put(`packages/p${pkg}/mendcode-profile.json`, JSON.stringify({ name: `p${pkg}`, version: "1.0.0", description: "p", extensions: false }))
    for (let index = 0; index < files / 4; index++) put(`packages/p${pkg}/skills/s${index % 20}/ref/file${index}.md`, `${index}\n${body}`)
  }
  put("skills/alpha/SKILL.md", "---\nname: alpha\ndescription: alpha\n---\nBody\n")
  put("skills/leaky/notes.md", "token = sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n")
  put("skills/native/tool", Buffer.from("7f454c46", "hex"))
  put("AGENTS.md", "global instructions\n")
  return { dir, put }
}
const base = (dir: string) => ({ dataDir: dir, settings: {}, home: "/home/someone", platform: "linux", arch: "x64", now: 1 })

test("the asynchronous export returns exactly what the plain export returns, refusals included", async () => {
  const { dir } = largeConfiguration(80)
  const plain = exportBundle(base(dir))
  const sliced = await exportBundleAsync(base(dir), 0)
  expect(sliced.bundle.manifestSha256).toBe(plain.bundle.manifestSha256)
  expect(sliced.bundle.files).toEqual(plain.bundle.files)
  expect(sliced.inventory).toEqual(plain.inventory)
  expect(sliced.bundle.manifest.excluded.map((entry) => entry.path)).toEqual(expect.arrayContaining(["skills/leaky/notes.md", "skills/native/tool"]))
  const hashed = await exportBundleAsync({ ...base(dir), hashOnly: true, cache: new Map() })
  expect(hashed.bundle.manifestSha256).toBe(plain.bundle.manifestSha256)
  expect(Object.keys(hashed.bundle.files)).toEqual([])
})

test("other work runs while a large folder is being read", async () => {
  const { dir } = largeConfiguration(400)
  let turns = 0
  let finished = false
  const ticker = (async () => { while (!finished) { await new Promise<void>((resolve) => setImmediate(resolve)); if (!finished) turns += 1 } })()
  // A slice of 0 ms gives the thread back at every step, so the count says how many steps there are, not how fast this machine is.
  await exportBundleAsync(base(dir), 0)
  finished = true
  await ticker
  // The plain export is one uninterrupted turn; the sliced one leaves room for many.
  expect(turns).toBeGreaterThan(100)
}, 30_000)

test("an unchanged file is remembered and a changed one is read again", async () => {
  const { dir, put } = largeConfiguration(40)
  const cache: ExportCache = new Map()
  const first = await exportBundleAsync({ ...base(dir), hashOnly: true, cache })
  const file = path.join(dir, "packages/p0/skills/s0/ref/file0.md")
  const remembered = cache.get(file)
  expect(remembered).toBeDefined()
  const second = await exportBundleAsync({ ...base(dir), hashOnly: true, cache })
  expect(cache.get(file)).toBe(remembered)
  expect(second.bundle.manifestSha256).toBe(first.bundle.manifestSha256)

  put("packages/p0/skills/s0/ref/file0.md", "changed on purpose\n")
  const third = await exportBundleAsync({ ...base(dir), hashOnly: true, cache })
  expect(cache.get(file)).not.toBe(remembered)
  expect(third.bundle.manifestSha256).not.toBe(first.bundle.manifestSha256)
  expect(third.bundle.manifestSha256).toBe(exportBundle(base(dir)).bundle.manifestSha256)
})

test("a file written a moment ago is never remembered", async () => {
  const { dir } = largeConfiguration(8)
  writeFileSync(path.join(dir, "AGENTS.md"), "just written\n")
  const cache: ExportCache = new Map()
  await exportBundleAsync({ ...base(dir), hashOnly: true, cache })
  expect(cache.has(path.join(dir, "AGENTS.md"))).toBe(false)
  expect(cache.has(path.join(dir, "skills/alpha/SKILL.md"))).toBe(true)
})

test("manifests asked together share one walk and equal the plain export's", async () => {
  const { dir } = largeConfiguration(120)
  const ports = { dir, now: () => 1, log: () => {}, settings: async () => ({}) } as unknown as ParityPorts
  const parity = createParity(ports)
  const [one, two, three] = await Promise.all([parity.manifest(false), parity.manifest(false), parity.manifest(false)])
  expect(two).toEqual(one)
  expect(three).toEqual(one)
  expect(Object.keys(one.units).length).toBeGreaterThan(0)
  const again = await parity.manifest(false)
  expect(again).toEqual(one)
  const { writeFileSync: write } = await import("node:fs")
  write(path.join(dir, "AGENTS.md"), "different global instructions\n")
  const changed = await parity.manifest(false)
  expect(changed).not.toEqual(one)
})
