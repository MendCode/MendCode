import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { gitRun } from "../src/pr-review/context"
import { linuxOnBattery } from "../src/on-battery"
import type { ReviewSessionFactory } from "../src/pr-review/engine"
import { PERF_CACHE_KEEP, canAffectCost, measurePerf, perfNote, perfOutcome, perfPrompt, pruneCache, type PerfRunInput, type PerfRunResult } from "../src/pr-review/perf"
import { runPrReview } from "../src/pr-review/run"

/**
 * The cost phase of a review of the MendCode repository (docs/pr-review.md "Performance of MendCode's own pull requests"): real git in
 * temp directories, a scripted review child, and a fake runner standing in for `scripts/perf-attrib.ts` (no build, no binary).
 */

const temps: string[] = []
afterEach(() => { for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const temp = () => { const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "pr-perf-"))); temps.push(dir); return dir }
async function git(cwd: string, ...args: string[]) {
  const done = await gitRun(["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], cwd)
  if (done.code !== 0) throw new Error(`git ${args.join(" ")} failed`)
  return done.out.trim()
}

/** A repository on main plus a branch that changes `changed`; `name` is the root package's name. */
async function pullRequest({ name = "mendcode", changed }: { name?: string; changed: Record<string, string> }) {
  const dir = temp()
  await git(dir, "init", "-q", "-b", "main")
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name }))
  mkdirSync(path.join(dir, "scripts"))
  writeFileSync(path.join(dir, "scripts", "perf-attrib.ts"), "// stand-in\n")
  mkdirSync(path.join(dir, ".mendcode"))
  writeFileSync(path.join(dir, ".mendcode", "review.yaml"), "enabled: true\n")
  await git(dir, "add", "-A")
  await git(dir, "commit", "-q", "-m", "base")
  const base = await git(dir, "rev-parse", "HEAD")
  await git(dir, "checkout", "-q", "-b", "feature")
  for (const [file, text] of Object.entries(changed)) { mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); writeFileSync(path.join(dir, file), text) }
  await git(dir, "add", "-A")
  await git(dir, "commit", "-q", "-m", "change")
  return { dir, base, head: await git(dir, "rev-parse", "HEAD") }
}

const TABLE = (headline: string) => `| metric | base | cand |\n|---|---|---|\n| ready RSS | 100 MB | 101 MB |\n\n**perf-attrib: ${headline}**`
const RISE = "sube: ready RSS +1 MB (noise 0.2 MB). Causes: module x"
const SAME = "igual o baja"

/** A runner that answers `result` and counts its calls. */
function runner(result: Partial<PerfRunResult>) {
  const calls: PerfRunInput[] = []
  return { calls, run: async (input: PerfRunInput): Promise<PerfRunResult> => { calls.push(input); return { code: 0, out: "", err: "", timedOut: false, ...result } } }
}

function child() {
  const prompts: string[] = []
  const factory: ReviewSessionFactory = async () => ({ async send(prompt) { prompts.push(prompt); return { text: JSON.stringify({ summary: "A change.", findings: [] }), tokens: { input: 10, output: 1 } } }, async close() {} })
  return { prompts, factory }
}
const review = (repo: { dir: string; base: string; head: string }, perf: Parameters<typeof runPrReview>[0]["perf"], kids: ReturnType<typeof child>) =>
  runPrReview({ repo: "MendCode/MendCode", number: 7, directory: repo.dir, base: repo.base, head: repo.head, publish: false, sessionFactory: kids.factory, state: { version: 1, lastHead: undefined, published: {} }, perf } as Parameters<typeof runPrReview>[0])

describe("which files can change what MendCode costs", () => {
  test("code and manifests count; docs, tests and fixtures alone do not", () => {
    expect(canAffectCost("apps/cli/src/ui/app.ts")).toBe(true)
    expect(canAffectCost("packages/daemon/src/daemon.ts")).toBe(true)
    expect(canAffectCost("package.json")).toBe(true)
    expect(canAffectCost("docs/pr-review.md")).toBe(false)
    expect(canAffectCost("apps/cli/test/model-page.test.ts")).toBe(false)
    expect(canAffectCost("packages/daemon/test/fixtures/a.ts")).toBe(false)
    expect(canAffectCost("README.md")).toBe(false)
  })
})

describe("measurePerf", () => {
  test("a repository that is not MendCode is not measured and the runner never starts", async () => {
    const repo = await pullRequest({ name: "shop", changed: { "apps/web/src/a.ts": "export const a = 1\n" } })
    const fake = runner({ out: TABLE(SAME) })
    expect(await measurePerf({ directory: repo.dir, base: repo.base, head: repo.head, git: gitRun, options: { dir: temp(), run: fake.run } })).toBeUndefined()
    expect(fake.calls).toHaveLength(0)
  })

  test("a docs-only or test-only diff is skipped", async () => {
    const repo = await pullRequest({ changed: { "docs/a.md": "# a\n", "apps/cli/test/a.test.ts": "export {}\n", "README.md": "x\n" } })
    const fake = runner({ out: TABLE(SAME) })
    expect(await measurePerf({ directory: repo.dir, base: repo.base, head: repo.head, git: gitRun, options: { dir: temp(), run: fake.run } })).toBeUndefined()
    expect(fake.calls).toHaveLength(0)
  })

  test("a fork's head is not built or run", async () => {
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    const fake = runner({ out: TABLE(SAME) })
    const outcome = await measurePerf({ directory: repo.dir, base: repo.base, head: repo.head, git: gitRun, fork: true, options: { dir: temp(), run: fake.run } })
    expect(outcome).toMatchObject({ status: "not-measured" })
    expect(fake.calls).toHaveLength(0)
  })

  test("exit 1 with a table is a measured rise; the runner gets the merge base, the head and a cache under the data dir", async () => {
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    const dir = temp()
    const fake = runner({ code: 1, out: TABLE(RISE) })
    const outcome = await measurePerf({ directory: repo.dir, base: repo.base, head: repo.head, git: gitRun, options: { dir, run: fake.run } })
    expect(outcome).toMatchObject({ status: "measured", rose: true, base: repo.base, head: repo.head })
    expect(fake.calls[0]).toMatchObject({ base: repo.base, head: repo.head, cacheDir: path.join(dir, "cache") })
    expect(readdirSync(path.join(dir, "tmp"))).toEqual([])
  })

  test("a timeout and a failing script are not-measured with the reason", async () => {
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    const timeout = await measurePerf({ directory: repo.dir, base: repo.base, head: repo.head, git: gitRun, options: { dir: temp(), timeoutMs: 120_000, run: runner({ code: null, timedOut: true }).run } })
    expect(timeout).toEqual({ status: "not-measured", reason: "perf-attrib did not finish in 2 minutes" })
    const failed = await measurePerf({ directory: repo.dir, base: repo.base, head: repo.head, git: gitRun, options: { dir: temp(), run: runner({ code: 2, err: "build failed in base\n" }).run } })
    expect(failed).toEqual({ status: "not-measured", reason: "perf-attrib failed (exit 2): build failed in base" })
    const thrown = await measurePerf({ directory: repo.dir, base: repo.base, head: repo.head, git: gitRun, options: { dir: temp(), run: async () => { throw new Error("spawn bun ENOENT") } } })
    expect(thrown).toMatchObject({ status: "not-measured", reason: expect.stringContaining("spawn bun ENOENT") })
  })

  test("an uncaught error is reported by its error line, not by bun's version footer", () => {
    const result = { code: 1, out: "", err: "error: Cannot find module '@mendcode/store' from '/x/scripts/perf-attrib.ts'\n\nBun v1.3.13 (macOS arm64)\n", timedOut: false }
    expect(perfOutcome({ result, from: "a", head: "b", timeoutMs: 1 })).toEqual({ status: "not-measured", reason: "perf-attrib failed (exit 1): error: Cannot find module '@mendcode/store' from '/x/scripts/perf-attrib.ts'" })
  })

  test("the real runner installs a checkout's missing dependencies from the lockfile first, then removes them", async () => {
    const { perfAttribProcess } = await import("../src/pr-review/perf")
    const bin = temp()
    const checkout = temp()
    const log = path.join(bin, "calls.log")
    // A stand-in bun: install creates node_modules; the script answers only when they exist, as the real one does.
    writeFileSync(path.join(bin, "bun"), `#!/bin/sh\necho "$*" >> "${log}"\nif [ "$1" = install ]; then mkdir -p node_modules; exit 0; fi\n[ -d node_modules ] || { echo "error: Cannot find module '@mendcode/store'" >&2; exit 1; }\necho "**perf-attrib: same**"\n`, { mode: 0o755 })
    const saved = process.env.PATH
    process.env.PATH = `${bin}:${saved}`
    try {
      const result = await perfAttribProcess({ directory: checkout, base: "a", head: "b", cacheDir: temp(), tmpDir: temp(), timeoutMs: 30_000 })
      expect(result).toMatchObject({ code: 0, out: "**perf-attrib: same**\n" })
      expect(readFileSync(log, "utf8").split("\n").filter(Boolean)).toEqual(["install --frozen-lockfile", expect.stringContaining("scripts/perf-attrib.ts --base a --cand b --markdown --cache")])
      expect(existsSync(path.join(checkout, "node_modules"))).toBe(false)
      // A checkout that has them is left as it is: no install, nothing removed.
      mkdirSync(path.join(checkout, "node_modules"))
      await perfAttribProcess({ directory: checkout, base: "a", head: "b", cacheDir: temp(), tmpDir: temp(), timeoutMs: 30_000 })
      expect(readFileSync(log, "utf8").split("\n").filter((line) => line.startsWith("install"))).toHaveLength(1)
      expect(existsSync(path.join(checkout, "node_modules"))).toBe(true)
    } finally { process.env.PATH = saved }
  })

  test("on battery nothing is measured, and the pull request is not asked for numbers", async () => {
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    const fake = runner({ out: TABLE(SAME) })
    const outcome = await measurePerf({ directory: repo.dir, base: repo.base, head: repo.head, git: gitRun, options: { dir: temp(), run: fake.run, onBattery: async () => true } })
    expect(fake.calls).toHaveLength(0)
    expect(perfNote(outcome!)).toBe("Performance was not measured: the computer that reviews was running on battery.")
    expect(perfPrompt(outcome!)).toContain("do not report the missing measurement")
    expect(perfPrompt({ status: "not-measured", reason: "x" })).toContain("report a major performance finding")
  })

  test("a power source that cannot be read measures nothing", async () => {
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    const fake = runner({ out: TABLE(SAME) })
    const outcome = await measurePerf({ directory: repo.dir, base: repo.base, head: repo.head, git: gitRun, options: { dir: temp(), run: fake.run, onBattery: async () => undefined } })
    expect(fake.calls).toHaveLength(0)
    expect(outcome).toMatchObject({ status: "not-measured", paused: true, reason: "the computer that reviews could not tell whether it was on battery" })
  })

  test("unplugging the charger stops the measurement with everything it started, and the next one runs", async () => {
    const { perfAttribProcess } = await import("../src/pr-review/perf")
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    const bin = temp(), pids = path.join(bin, "pids")
    writeFileSync(path.join(bin, "bun"), `#!/bin/sh\n[ "$1" = install ] && exit 0\nsleep 60 &\necho "$$ $!" > "${pids}"\nwait\n`, { mode: 0o755 })
    const saved = process.env.PATH
    process.env.PATH = `${bin}:${saved}`
    const dir = temp()
    try {
      const outcome = await measurePerf({ directory: repo.dir, base: repo.base, head: repo.head, git: gitRun, options: { dir, run: perfAttribProcess, powerCheckMs: 20, onBattery: async () => existsSync(pids) && readFileSync(pids, "utf8").includes("\n") } })
      expect(outcome).toMatchObject({ status: "not-measured", paused: true })
    } finally { process.env.PATH = saved }
    await Bun.sleep(50)
    for (const pid of readFileSync(pids, "utf8").trim().split(" ")) expect(() => process.kill(Number(pid), 0)).toThrow()
    expect(readdirSync(path.join(dir, "tmp"))).toEqual([])
    expect(await measurePerf({ directory: repo.dir, base: repo.base, head: repo.head, git: gitRun, options: { dir, run: runner({ out: TABLE(SAME) }).run } })).toMatchObject({ status: "measured" })
  })

  test("a process that left the measurement's group and holds its output does not keep the next one waiting", async () => {
    const { perfAttribProcess } = await import("../src/pr-review/perf")
    const bin = temp(), left = path.join(bin, "left"), checkout = temp()
    mkdirSync(path.join(checkout, "node_modules"))
    writeFileSync(path.join(bin, "leave.ts"), `const child = require("node:child_process").spawn("sleep", ["20"], { detached: true, stdio: "inherit" }); require("node:fs").writeFileSync(${JSON.stringify(left)}, String(child.pid)); child.unref(); console.log("table")`)
    writeFileSync(path.join(bin, "bun"), `#!/bin/sh\nexec "${process.execPath}" "${path.join(bin, "leave.ts")}"\n`, { mode: 0o755 })
    const saved = process.env.PATH
    process.env.PATH = `${bin}:${saved}`
    try {
      const started = Date.now()
      expect(await perfAttribProcess({ directory: checkout, base: "a", head: "b", cacheDir: temp(), tmpDir: temp(), timeoutMs: 10_000 })).toMatchObject({ code: 0, out: "table\n", timedOut: false })
      expect(Date.now() - started).toBeLessThan(8_000)
    } finally {
      process.env.PATH = saved
      if (existsSync(left)) try { process.kill(Number(readFileSync(left, "utf8")), "SIGKILL") } catch { /* it ended */ }
    }
  }, 30_000)

  test("a measurement the charger's unplugging stopped leaves the build cache pruned too", async () => {
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    const dir = temp()
    let unplugged = false
    const run = async ({ cacheDir, signal }: { cacheDir: string; signal?: AbortSignal | undefined }): Promise<PerfRunResult> => {
      for (let n = 0; n < PERF_CACHE_KEEP + 3; n++) writeFileSync(path.join(cacheDir, `build-${n}`), "x")
      unplugged = true
      while (!signal!.aborted) await Bun.sleep(5)
      return { code: null, out: "", err: "", timedOut: false }
    }
    expect(await measurePerf({ directory: repo.dir, base: repo.base, head: repo.head, git: gitRun, options: { dir, run, powerCheckMs: 10, onBattery: async () => unplugged } })).toMatchObject({ paused: true })
    expect(readdirSync(path.join(dir, "cache"))).toHaveLength(PERF_CACHE_KEEP)
  })

  test("two reviews never measure at the same time, also when the first one fails", async () => {
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    let running = 0, most = 0, calls = 0
    const run = async (): Promise<PerfRunResult> => {
      most = Math.max(most, ++running)
      await Bun.sleep(20)
      running--
      if (++calls === 1) throw new Error("broken")
      return { code: 0, out: TABLE(SAME), err: "", timedOut: false }
    }
    const measure = () => measurePerf({ directory: repo.dir, base: repo.base, head: repo.head, git: gitRun, options: { dir: temp(), run } })
    const outcomes = await Promise.all([measure(), measure(), measure()])
    expect(most).toBe(1)
    // Which of the three gets to run first is up to git's own timing.
    expect(outcomes.map((outcome) => outcome!.status).sort()).toEqual(["measured", "measured", "not-measured"])
  })

  test("Linux: only a discharging battery of the computer itself counts", async () => {
    const root = temp()
    const supply = (name: string, files: Record<string, string>) => { mkdirSync(path.join(root, name), { recursive: true }); for (const [file, text] of Object.entries(files)) writeFileSync(path.join(root, name, file), `${text}\n`) }
    expect(await linuxOnBattery(path.join(root, "none"))).toBe(false)
    supply("AC", { type: "Mains", online: "0" })
    supply("mouse", { type: "Battery", scope: "Device", status: "Discharging" })
    supply("BAT0", { type: "Battery", status: "Charging" })
    expect(await linuxOnBattery(root)).toBe(false)
    // A battery of the computer whose state cannot be read: nobody can say it is plugged in.
    mkdirSync(path.join(root, "BAT1", "status"), { recursive: true })
    writeFileSync(path.join(root, "BAT1", "type"), "Battery\n")
    expect(await linuxOnBattery(root)).toBe(undefined)
    supply("BAT0", { status: "Discharging" })
    expect(await linuxOnBattery(root)).toBe(true)
  })

  test("without bun the phase says so", async () => {
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    const outcome = await measurePerf({ directory: repo.dir, base: repo.base, head: repo.head, git: gitRun, options: { dir: temp(), hasBun: () => false } })
    expect(outcome).toMatchObject({ status: "not-measured", reason: expect.stringContaining("bun is not installed") })
  })
})

describe("perfOutcome", () => {
  test("exit 0 without the headline is a failure, not a table", () => {
    expect(perfOutcome({ result: { code: 0, out: "garbage", err: "", timedOut: false }, from: "a", head: "b", timeoutMs: 1 }).status).toBe("not-measured")
  })
})

describe("the build cache", () => {
  test("keeps the newest builds, drops the old and the abandoned partial ones, and a reuse refreshes a build", () => {
    const cacheDir = temp()
    const now = 10 * 24 * 60 * 60_000
    const put = (name: string, ageMs: number) => { const file = path.join(cacheDir, name); writeFileSync(file, "x"); utimesSync(file, new Date(now - ageMs), new Date(now - ageMs)) }
    put("a-darwin-arm64", 60_000); put("b-darwin-arm64", 120_000); put("c-darwin-arm64", 180_000)
    put("old-darwin-arm64", 5 * 24 * 60 * 60_000); put("d-darwin-arm64.part-1", 2 * 60 * 60_000); put("e-darwin-arm64.part-2", 60_000)
    pruneCache({ cacheDir, now, keep: 2 })
    expect(readdirSync(cacheDir).sort()).toEqual(["a-darwin-arm64", "b-darwin-arm64", "e-darwin-arm64.part-2"])
  })

  test("a second review of the same commits hands the runner the same cache with the builds still there", async () => {
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    const dir = temp()
    const seen: boolean[] = []
    const run = async (input: PerfRunInput): Promise<PerfRunResult> => {
      const built = path.join(input.cacheDir, `${input.head}-test`)
      seen.push(existsSync(built))
      writeFileSync(built, "binary")
      return { code: 0, out: TABLE(SAME), err: "", timedOut: false }
    }
    await measurePerf({ directory: repo.dir, base: repo.base, head: repo.head, git: gitRun, options: { dir, run } })
    await measurePerf({ directory: repo.dir, base: repo.base, head: repo.head, git: gitRun, options: { dir, run } })
    expect(seen).toEqual([false, true])
  })
})

describe("the review of a MendCode pull request", () => {
  test("the table goes to the model and the review details; no rise, no finding", async () => {
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    const kids = child()
    const run = await review(repo, { dir: temp(), run: runner({ code: 0, out: TABLE(SAME) }).run }, kids)
    expect(kids.prompts[0]).toContain("<perf_attrib>")
    expect(kids.prompts[0]).toContain("ready RSS")
    expect(run.info?.perf).toContain("| ready RSS | 100 MB | 101 MB |")
    expect(run.outcome?.result.findings ?? []).toEqual([])
  })

  test("a measured rise is a critical performance finding on the changed line, cited with the numbers", async () => {
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    const kids = child()
    const run = await review(repo, { dir: temp(), run: runner({ code: 1, out: TABLE(RISE) }).run }, kids)
    const finding = run.outcome?.result.findings.find((item) => item.category === "performance")
    expect(finding).toMatchObject({ severity: "critical", path: "apps/cli/src/a.ts", line: 1 })
    expect(finding?.summary).toContain("ready RSS +1 MB")
    expect(run.info?.perf).toContain("sube")
  })

  test("a timeout leaves the review whole, with a note that performance was not measured and why", async () => {
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    const kids = child()
    const run = await review(repo, { dir: temp(), timeoutMs: 60_000, run: runner({ code: null, timedOut: true }).run }, kids)
    expect(run.status).not.toBe("failed")
    expect(run.info?.notes.some((note) => note.startsWith("Performance was not measured: perf-attrib did not finish"))).toBe(true)
    expect(kids.prompts[0]).toContain("NOT measured")
    expect(run.info?.perf).toBeUndefined()
  })

  test("without the phase configured (other repositories, or the setting off) nothing about performance reaches the model", async () => {
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    const kids = child()
    const run = await review(repo, undefined, kids)
    expect(kids.prompts[0]).not.toContain("perf_attrib")
    expect(run.info?.perf).toBeUndefined()
  })
})

/**
 * A measured rise is the cost phase's finding, not a model's: on a later head the measurement decides whether it still holds, and no
 * verifier is asked about it again (a model re-reading code to judge a number it cannot measure is spent for nothing).
 */
describe("a measured rise on a later head", () => {
  async function later(headline: string, { forcePush = false } = {}) {
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    const first = await review(repo, { dir: temp(), run: runner({ code: 1, out: TABLE(RISE) }).run }, child())
    const rise = first.outcome!.result.findings.find((item) => item.category === "performance")!
    writeFileSync(path.join(repo.dir, "apps/cli/src/a.ts"), "export const a = 2\n")
    // A force push rewrites the reviewed head away, so the next review is a whole-PR one (incremental false, no explicit full).
    if (forcePush) await git(repo.dir, "commit", "-q", "--amend", "-am", "smaller")
    else await git(repo.dir, "commit", "-q", "-am", "smaller")
    const head = await git(repo.dir, "rev-parse", "HEAD")
    const kids = child()
    const run = await runPrReview({
      repo: "MendCode/MendCode", number: 7, directory: repo.dir, base: repo.base, head, publish: false, sessionFactory: kids.factory,
      state: { version: 1, lastHead: repo.head, published: { [rise.id]: { commentId: 1, finding: rise } } },
      perf: { dir: temp(), run: runner({ code: headline === RISE ? 1 : 0, out: TABLE(headline) }).run },
    } as Parameters<typeof runPrReview>[0])
    return { run, rise, prompts: kids.prompts }
  }

  test("a head measured without the rise fixes it, and no verifier is asked about it", async () => {
    const { run, rise, prompts } = await later(SAME)
    expect(run.incremental).toBe(true)
    expect(run.fixed).toEqual([rise.id])
    expect(prompts.some((prompt) => prompt.includes("second reviewer"))).toBe(false)
  })

  test("after a force push, a whole-PR review measured without the rise fixes it too", async () => {
    const { run, rise } = await later(SAME, { forcePush: true })
    expect(run.incremental).toBe(false)
    expect(run.fixed).toEqual([rise.id])
  })

  test("after a force push, a head that still rises keeps it open", async () => {
    const { run, rise } = await later(RISE, { forcePush: true })
    expect(run.incremental).toBe(false)
    expect(run.fixed ?? []).not.toContain(rise.id)
  })

  test("a head that still rises keeps it open, and no verifier is asked about it either", async () => {
    const { run, prompts } = await later(RISE)
    expect(run.fixed).toEqual([])
    expect(prompts.some((prompt) => prompt.includes("second reviewer"))).toBe(false)
  })
})

/** The reviewer's performance findings must not rest on one noisy measurement (docs/pr-review.md, "A rise blocks only when it reproduces"). */
describe("a rise needs a second measurement", () => {
  /** A runner that answers each call from `answers` in turn, the last one for any further call. */
  function scripted(answers: Array<Partial<PerfRunResult>>) {
    const calls: PerfRunInput[] = []
    return { calls, run: async (input: PerfRunInput): Promise<PerfRunResult> => { calls.push(input); return { code: 0, out: "", err: "", timedOut: false, ...answers[Math.min(calls.length - 1, answers.length - 1)] } } }
  }
  const rise = { code: 1, out: TABLE(RISE) }
  const flat = { code: 0, out: TABLE(SAME) }

  test("a rise the second measurement reproduces is confirmed, and blocks as a critical finding", async () => {
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    const fake = scripted([rise, rise])
    const outcome = await measurePerf({ directory: repo.dir, base: repo.base, head: repo.head, git: gitRun, options: { dir: temp(), run: fake.run, rounds: 7 } })
    expect(outcome).toMatchObject({ status: "measured", rose: true, confirmed: true })
    expect(fake.calls).toHaveLength(2)
    expect(fake.calls.map((call) => call.rounds)).toEqual([7, 7])
    const run = await review(repo, { dir: temp(), run: scripted([rise, rise]).run }, child())
    const finding = run.outcome?.result.findings.find((item) => item.category === "performance")
    expect(finding).toMatchObject({ severity: "critical", verdict: "confirmed" })
  })

  test("a second rise in a different metric does not confirm the first: the first was noise", async () => {
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    const footprint = { code: 1, out: TABLE("sube: ready.footprint_mb +4MB. Causes: module x") }
    const cpu = { code: 1, out: TABLE("sube: turn.cpu_ms +300ms. Causes: none above noise") }
    const outcome = await measurePerf({ directory: repo.dir, base: repo.base, head: repo.head, git: gitRun, options: { dir: temp(), run: scripted([footprint, cpu]).run } })
    expect(outcome).toMatchObject({ status: "measured", rose: false })
    expect((outcome as { markdown: string }).markdown).toContain("other metrics")
    const same = await measurePerf({ directory: repo.dir, base: repo.base, head: repo.head, git: gitRun, options: { dir: temp(), run: scripted([footprint, { code: 1, out: TABLE("sube: ready.footprint_mb +5MB; turn.cpu_ms +300ms. Causes: x") }]).run } })
    expect(same).toMatchObject({ rose: true, confirmed: true })
  })

  test("a rise the second measurement does not reproduce is noise: no finding, and the details say so", async () => {
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    const run = await review(repo, { dir: temp(), run: scripted([rise, flat]).run }, child())
    expect(run.outcome?.result.findings.filter((item) => item.category === "performance")).toEqual([])
    expect(run.info?.perf).toContain("did not reproduce the rise")
  })

  test("a rise whose second measurement cannot finish is possible noise: minor, plausible, never blocking", async () => {
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    const run = await review(repo, { dir: temp(), run: scripted([rise, { code: null, timedOut: true }]).run }, child())
    const finding = run.outcome?.result.findings.find((item) => item.category === "performance")
    expect(finding).toMatchObject({ severity: "minor", verdict: "plausible" })
    expect(finding?.detail).toContain("possible noise")
  })

  test("a measurement without a rise runs once", async () => {
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    const fake = scripted([flat])
    await measurePerf({ directory: repo.dir, base: repo.base, head: repo.head, git: gitRun, options: { dir: temp(), run: fake.run } })
    expect(fake.calls).toHaveLength(1)
  })

  test("an incremental review measures its own increment; while a measured rise is open it measures the whole pull request", async () => {
    const repo = await pullRequest({ changed: { "apps/cli/src/a.ts": "export const a = 1\n" } })
    const first = await review(repo, { dir: temp(), run: scripted([rise]).run }, child())
    const open = first.outcome!.result.findings.find((item) => item.category === "performance")!
    writeFileSync(path.join(repo.dir, "apps/cli/src/b.ts"), "export const b = 1\n")
    await git(repo.dir, "add", "-A")
    await git(repo.dir, "commit", "-q", "-m", "increment")
    const head = await git(repo.dir, "rev-parse", "HEAD")
    const measure = async (published: Record<string, { commentId: number; finding: typeof open }>) => {
      const fake = scripted([flat])
      await runPrReview({ repo: "MendCode/MendCode", number: 7, directory: repo.dir, base: repo.base, head, publish: false, sessionFactory: child().factory, state: { version: 1, lastHead: repo.head, published }, perf: { dir: temp(), run: fake.run } } as Parameters<typeof runPrReview>[0])
      return fake.calls[0]
    }
    expect((await measure({}))?.base).toBe(repo.head)
    expect((await measure({ [open.id]: { commentId: 1, finding: open } }))?.base).toBe(repo.base)
  })
})
