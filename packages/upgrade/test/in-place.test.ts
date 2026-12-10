import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
import path from "node:path"
import { sha256Hex } from "../src/checksum"
import { UpgradeError } from "../src/errors"
import { runningInstallPath } from "../src/install"
import { get, nodeFs, smokeRun, type GithubAccess } from "../src/io"
import type { UpgradePorts } from "../src/ports"
import { runUpgrade, type UpgradeRequest } from "../src/upgrade"
import { fakePorts, LINUX_X64, release, REPO, tempDir } from "./helpers"

const cleanups: (() => void)[] = []
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup() })
const digest = (text: string) => sha256Hex(new TextEncoder().encode(text))
const text = (file: string) => readFileSync(file, "utf8")
const linux = (content: string, version = "1.1.0") => ({ [`mendcode-${version}-linux-x64`]: content })

/** An install the way install.sh makes it: the program and its receipt in one folder that is not the data directory. */
function installed(content = "old") {
  const temp = tempDir()
  cleanups.push(temp.cleanup)
  const dataDir = path.join(temp.dir, "data")
  const installDir = path.join(temp.dir, "bin")
  const program = path.join(installDir, "mendcode")
  mkdirSync(installDir, { recursive: true })
  writeFileSync(program, content, { mode: 0o755 })
  writeFileSync(path.join(installDir, ".mendcode-install"), `schema=mendcode.install.v1\nbinary=mendcode\nsha256=${digest(content)}\ntier=full\n`)
  const request = (overrides: Partial<UpgradeRequest> = {}): UpgradeRequest => ({ dataDir, home: path.join(temp.dir, "home"), repo: REPO, check: false, force: false, rollback: false, currentVersion: "1.0.0", platform: LINUX_X64, installPath: program, ...overrides })
  return { temp, dataDir, installDir, program, request }
}

describe("an upgrade replaces the program that runs", () => {
  test("the installed program is replaced where it lives, its receipt follows and the data directory gets no program", async () => {
    const box = installed("old")
    const { ports } = fakePorts([release({ tag: "v1.1.0", binaries: linux("new") })])
    const result = await runUpgrade(box.request(), ports)
    expect(result).toMatchObject({ status: "installed", installedTo: box.program })
    expect(text(box.program)).toBe("new")
    expect(text(`${box.program}.prev`)).toBe("old")
    expect(existsSync(`${box.program}.new`)).toBe(false)
    expect(text(path.join(box.installDir, ".mendcode-install"))).toBe(`schema=mendcode.install.v1\nbinary=mendcode\nsha256=${digest("new")}\ntier=full\n`)
    expect(existsSync(path.join(box.dataDir, "bin"))).toBe(false)
    expect(readdirSync(box.installDir).sort()).toEqual([".mendcode-install", "mendcode", "mendcode.prev"])
  })

  test("a second upgrade can be rolled back, and the receipt follows the rollback", async () => {
    const box = installed("v0")
    await runUpgrade(box.request(), fakePorts([release({ tag: "v1.1.0", binaries: linux("v1") })]).ports)
    await runUpgrade(box.request({ currentVersion: "1.1.0" }), fakePorts([release({ tag: "v1.2.0", binaries: linux("v2", "1.2.0") })]).ports)
    const back = await runUpgrade(box.request({ rollback: true, repo: "" }), fakePorts([]).ports)
    expect(back).toMatchObject({ status: "rolled-back", installedTo: box.program })
    expect(text(box.program)).toBe("v1")
    expect(text(`${box.program}.prev`)).toBe("v2")
    expect(text(path.join(box.installDir, ".mendcode-install"))).toContain(`sha256=${digest("v1")}`)
  })

  test("a program that does not start is never put in place, and nothing is left behind", async () => {
    const box = installed("old")
    const { ports } = fakePorts([release({ tag: "v1.1.0", binaries: linux("broken") })])
    const refusing: UpgradePorts = { ...ports, smoke: async () => { throw new UpgradeError("smoke", "the downloaded program does not start on this machine (exit 126); the installed one was not replaced") } }
    await expect(runUpgrade(box.request(), refusing)).rejects.toThrow("does not start")
    expect(text(box.program)).toBe("old")
    expect(readdirSync(box.installDir).sort()).toEqual([".mendcode-install", "mendcode"])
    expect(text(path.join(box.installDir, ".mendcode-install"))).toContain(`sha256=${digest("old")}`)
  })

  test("the staged program is the one that is smoke-run", async () => {
    const box = installed("old")
    const ran: string[] = []
    const { ports } = fakePorts([release({ tag: "v1.1.0", binaries: linux("new") })])
    await runUpgrade(box.request(), { ...ports, smoke: async (file) => { ran.push(`${path.basename(file)}:${text(file)}`) } })
    expect(ran).toEqual(["mendcode.new:new"])
  })

  test("the running program is found through a symlink, so a link is never replaced by a file", () => {
    const box = installed("old")
    const link = path.join(box.temp.dir, "link")
    symlinkSync(box.program, link)
    expect(runningInstallPath({ runningBinary: link })).toBe(realpathSync(box.program))
    expect(runningInstallPath({})).toBeUndefined()
  })
})

describe("smoke run", () => {
  test("accepts a program that prints and exits, refuses one that fails, one that is not executable and one that hangs", async () => {
    const box = installed()
    const good = path.join(box.installDir, "good")
    writeFileSync(good, "#!/bin/sh\necho 1.0.0\n", { mode: 0o755 })
    await smokeRun(good)
    const bad = path.join(box.installDir, "bad")
    writeFileSync(bad, "#!/bin/sh\necho 'wrong libc' >&2\nexit 3\n", { mode: 0o755 })
    await expect(smokeRun(bad)).rejects.toThrow("exit 3: wrong libc")
    const plain = path.join(box.installDir, "plain")
    writeFileSync(plain, "data", { mode: 0o644 })
    await expect(smokeRun(plain)).rejects.toThrow("cannot be started")
    const slow = path.join(box.installDir, "slow")
    writeFileSync(slow, "#!/bin/sh\nexec sleep 30\n", { mode: 0o755 })
    await expect(smokeRun(slow, 200)).rejects.toThrow("does not start")
  })

  test("a program that ignores SIGTERM and keeps its pipes open is killed at the deadline and the wait ends", async () => {
    const box = installed()
    const stubborn = path.join(box.installDir, "stubborn")
    writeFileSync(stubborn, "#!/bin/sh\ntrap '' TERM\nwhile :; do sleep 1; done\n", { mode: 0o755 })
    const started = Date.now()
    await expect(smokeRun(stubborn, 200, 200)).rejects.toThrow("does not start")
    expect(Date.now() - started).toBeLessThan(3_000)
  })
})

describe("reading GitHub", () => {
  const url = "https://api.github.com/repos/MendCode/MendCode/releases?per_page=100"
  const access = (answers: Array<() => Response | Promise<Response>>): { github: GithubAccess; calls: () => number; waits: number[] } => {
    let calls = 0
    const waits: number[] = []
    const fetcher = (async () => answers[Math.min(calls++, answers.length - 1)]!()) as unknown as typeof fetch
    return { github: { fetch: fetcher, token: async () => undefined, sleep: async (ms) => void waits.push(ms) }, calls: () => calls, waits }
  }

  test("a dropped connection and a busy server are retried with growing waits, then succeed", async () => {
    const box = access([() => { throw new TypeError("fetch failed") }, () => new Response("busy", { status: 503 }), () => new Response("payload")])
    expect(new TextDecoder().decode(await get(url, 1000, 1024, box.github))).toBe("payload")
    expect(box.calls()).toBe(3)
    expect(box.waits).toEqual([1000, 2000])
  })

  test("a network that stays down ends with the host and what to check, after three attempts", async () => {
    const box = access([() => { throw new TypeError("fetch failed") }])
    await expect(get(url, 1000, 1024, box.github)).rejects.toThrow("cannot reach api.github.com (fetch failed); check the network connection")
    expect(box.calls()).toBe(3)
  })

  test("a refusal is final at once and a used-up request limit says when it opens and how to raise it", async () => {
    const missing = access([() => new Response("{}", { status: 404 })])
    await expect(get(url, 1000, 1024, missing.github)).rejects.toThrow("answered 404")
    expect(missing.calls()).toBe(1)
    const reset = String(Math.floor(Date.now() / 1000) + 600)
    const limited = access([() => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset } })])
    await expect(get(url, 1000, 1024, limited.github)).rejects.toThrow(/request limit is used up until .*gh auth login/)
    expect(limited.calls()).toBe(1)
  })
})

describe("data directory", () => {
  test("an in-place upgrade leaves only its state files there, and the lock is released", async () => {
    const box = installed("old")
    await runUpgrade(box.request(), fakePorts([release({ tag: "v1.1.0", binaries: linux("new") })]).ports)
    expect(readdirSync(box.dataDir).sort()).toEqual(["upgrade-recovery.json", "upgrade.json"])
  })
})

describe("one installed program, several data directories", () => {
  test("an upgrade naming another data directory is refused while the first holds the installed program, and nothing of it is touched", async () => {
    const box = installed("one")
    const held = await nodeFs.lock(box.installDir, "install.lock")
    const refused = await runUpgrade(box.request({ dataDir: path.join(box.temp.dir, "other-data") }), fakePorts([release({ tag: "v1.1.0", binaries: linux("two") })]).ports).then(() => undefined, (error: UpgradeError) => error)
    expect(refused?.code).toBe("busy")
    expect(text(box.program)).toBe("one")
    expect(existsSync(`${box.program}.new`)).toBe(false)
    await held()
    await runUpgrade(box.request(), fakePorts([release({ tag: "v1.1.0", binaries: linux("two") })]).ports)
    expect(text(box.program)).toBe("two")
    expect(existsSync(path.join(box.installDir, "install.lock"))).toBe(false)
  })

  test("a rollback holds the installed program too", async () => {
    const box = installed("v0")
    await runUpgrade(box.request(), fakePorts([release({ tag: "v1.1.0", binaries: linux("v1") })]).ports)
    await runUpgrade(box.request({ currentVersion: "1.1.0" }), fakePorts([release({ tag: "v1.2.0", binaries: linux("v2", "1.2.0") })]).ports)
    const held = await nodeFs.lock(box.installDir, "install.lock")
    const refused = await runUpgrade(box.request({ rollback: true, repo: "" }), fakePorts([]).ports).then(() => undefined, (error: UpgradeError) => error)
    expect(refused?.code).toBe("busy")
    expect(text(box.program)).toBe("v2")
    await held()
  })

  test("links left at the staging and backup names are replaced, never written through to the files they point at", async () => {
    const box = installed("old")
    const victimNext = path.join(box.temp.dir, "victim-next")
    const victimPrev = path.join(box.temp.dir, "victim-prev")
    writeFileSync(victimNext, "keep next")
    writeFileSync(victimPrev, "keep prev")
    symlinkSync(victimNext, `${box.program}.new`)
    symlinkSync(victimPrev, `${box.program}.prev`)
    await runUpgrade(box.request(), fakePorts([release({ tag: "v1.1.0", binaries: linux("new") })]).ports)
    expect(text(victimNext)).toBe("keep next")
    expect(text(victimPrev)).toBe("keep prev")
    expect(text(box.program)).toBe("new")
    expect(lstatSync(box.program).isSymbolicLink()).toBe(false)
    expect(lstatSync(`${box.program}.prev`).isSymbolicLink()).toBe(false)
    expect(text(`${box.program}.prev`)).toBe("old")
  })
})
