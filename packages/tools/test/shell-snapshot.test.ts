import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, statSync, writeFileSync, readFileSync } from "node:fs"
import path from "node:path"
import { shell } from "../src"
import { defaultShell, gitBashPath, shellArgv } from "../src/platform-shell"
import { captureScript, ensureSnapshot, renderSnapshot, resetSnapshots, snapshotKey, snapshotPolicy, snapshotSupported } from "../src/shell-snapshot"
import { makeContext, useTempDir } from "./helpers"

const tmp = useTempDir()
afterEach(() => resetSnapshots())

const posix = process.platform !== "win32"
const bash = existsSync("/bin/bash") ? "/bin/bash" : undefined
const homeWith = (files: Record<string, string>) => {
  const home = tmp()
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(home, name), text)
  return home
}
const baseEnvironment = (home: string): Record<string, string | undefined> => ({ PATH: process.env.PATH, HOME: home, USER: process.env.USER, TMPDIR: process.env.TMPDIR })

describe("snapshot text", () => {
  test("keeps only what the login shell added or changed, never per-shell noise or per-call variables", () => {
    const raw = ["PATH=/opt/x:/usr/bin", "HOME=/home/u", "FOO=it's here", "PWD=/somewhere", "SHLVL=2", "_=/usr/bin/env", "MENDCODE_SESSION_ID=abc", "9BAD=1", "MULTI=a\nb"].join("\0") + "\0"
    const rendered = renderSnapshot({ raw, base: { PATH: "/usr/bin", HOME: "/home/u" } })!
    expect(rendered.text).toContain("export PATH='/opt/x:/usr/bin'")
    expect(rendered.text).toContain(`export FOO='it'\\''s here'`)
    expect(rendered.text).toContain("export MULTI='a\nb'")
    for (const absent of ["HOME=", "PWD", "SHLVL", "export _=", "MENDCODE_SESSION_ID", "9BAD"]) expect(rendered.text).not.toContain(absent)
    expect(rendered.variables).toBe(3)
  })

  test("a capture without PATH, or with oversized functions, is not trusted as a whole", () => {
    expect(renderSnapshot({ raw: "FOO=1\0", base: {} })).toBeUndefined()
    const big = `f () {\n${"echo x\n".repeat(30_000)}}\n`
    // Left out, commands that worked in the login shell would miss their functions: such a shell keeps `-l`.
    expect(renderSnapshot({ raw: `PATH=/a\0\0@@mendcode-functions@@\0${big}`, base: {} })).toBeUndefined()
  })

  test("only bash and zsh dump functions", () => {
    expect(captureScript("/bin/zsh")).toContain("typeset -f")
    expect(captureScript("/usr/bin/bash")).toContain("declare -f")
    expect(captureScript("/bin/sh")).not.toContain("-f")
    expect(snapshotSupported({ shell: "pwsh", platform: "linux" })).toBe(false)
    expect(snapshotSupported({ shell: "/bin/sh", platform: "win32" })).toBe(false)
    expect(snapshotSupported({ shell: "/usr/bin/fish", platform: "linux" })).toBe(false)
  })

  test("the key follows the starting environment and the profile files, not the session's own variables", () => {
    const file = path.join(tmp(), "profile")
    writeFileSync(file, "a")
    const key = (environment: Record<string, string>) => snapshotKey({ shell: "/bin/sh", environment, files: [file] })
    expect(key({ A: "1", MENDCODE_SESSION_ID: "x" })).toBe(key({ A: "1", MENDCODE_SESSION_ID: "y" }))
    expect(key({ A: "1" })).not.toBe(key({ A: "2" }))
    const before = key({ A: "1" })
    const later = new Date(Date.now() + 5_000)
    require("node:fs").utimesSync(file, later, later)
    expect(key({ A: "1" })).not.toBe(before)
  })
})

describe("argv", () => {
  test("a snapshot is sourced in place of -l; without one the login shell stays", () => {
    expect(shellArgv({ shell: "/bin/zsh", command: "echo hi", policy: { login: false, snapshot: "/tmp/it's.sh" } })).toEqual(["/bin/zsh", "-c", `[ -r '/tmp/it'\\''s.sh' ] && . '/tmp/it'\\''s.sh'\necho hi`])
    expect(shellArgv({ shell: "/bin/zsh", command: "echo hi", policy: { login: true } })).toEqual(["/bin/zsh", "-l", "-c", "echo hi"])
    expect(shellArgv({ shell: "/bin/sh", command: "echo hi", policy: { login: false, snapshot: "/s.sh", prefix: "set -u" } })[2]).toBe("[ -r '/s.sh' ] && . '/s.sh'\nset -u\necho hi")
  })
})

describe.skipIf(!posix)("capture", () => {
  test("one login shell run gives a private file that later commands source without -l", async () => {
    const home = homeWith({ ".profile": "export MC_SNAPSHOT_TEST=from-profile\nPATH=\"$HOME/bin:$PATH\"; export PATH\n" })
    const environment = baseEnvironment(home)
    const first = await ensureSnapshot({ shell: "/bin/sh", environment })
    expect(first).toBeDefined()
    expect(statSync(first!.path).mode & 0o777).toBe(0o600)
    expect(statSync(path.dirname(first!.path)).mode & 0o777).toBe(0o700)
    expect(readFileSync(first!.path, "utf8")).toContain("export MC_SNAPSHOT_TEST='from-profile'")
    expect(first!.bytes).toBeGreaterThan(0)
    expect(await ensureSnapshot({ shell: "/bin/sh", environment })).toBe(first!)
    const policy = await snapshotPolicy({ shell: "/bin/sh", policy: { login: true }, environment })
    expect(policy).toMatchObject({ login: false })
    expect(await snapshotPolicy({ shell: "/bin/sh", policy: { login: true }, environment })).toEqual(policy)
    const run = Bun.spawnSync(shellArgv({ shell: "/bin/sh", command: "echo $MC_SNAPSHOT_TEST; echo $PATH", policy }), { env: { PATH: "/usr/bin:/bin", HOME: home } })
    expect(run.stdout.toString()).toContain("from-profile")
    expect(run.stdout.toString()).toContain(`${home}/bin`)
  })

  test("another starting environment takes its own snapshot; a file goes only once nothing was handed it for a minute", async () => {
    const home = homeWith({ ".profile": "export MC_SNAPSHOT_TEST=one\n" })
    let clock = 1_000
    const at = (extra: string) => ensureSnapshot({ shell: "/bin/sh", environment: { ...baseEnvironment(home), EXTRA: extra }, now: () => clock })
    const first = await at("1")
    const second = await at("2")
    expect(second!.path).not.toBe(first!.path)
    // Two sessions with different environments: the first one's command may not have read its file yet.
    expect(existsSync(first!.path)).toBe(true)
    clock += 50_000
    expect(await at("1")).toBe(first!)
    clock += 50_000
    const third = await at("3")
    expect(existsSync(first!.path)).toBe(true)
    expect(existsSync(second!.path)).toBe(false)
    expect(existsSync(third!.path)).toBe(true)
  })

  test("after the time limit the profile is read again", async () => {
    const home = homeWith({ ".profile": "export MC_SNAPSHOT_TEST=one\n" })
    const environment = baseEnvironment(home)
    let clock = 1_000
    const first = await ensureSnapshot({ shell: "/bin/sh", environment, now: () => clock })
    clock += 11 * 60_000
    const second = await ensureSnapshot({ shell: "/bin/sh", environment, now: () => clock })
    expect(second!.path).not.toBe(first!.path)
  })

  test.skipIf(!bash)("bash functions from the profile come along", async () => {
    const home = homeWith({ ".bash_profile": "mcfn() { echo function-ran; }\nexport MC_B=1\n" })
    const environment = baseEnvironment(home)
    const snapshot = await ensureSnapshot({ shell: bash!, environment })
    expect(snapshot!.functions).toBeGreaterThan(0)
    const run = Bun.spawnSync(shellArgv({ shell: bash!, command: "mcfn", policy: { snapshot: snapshot!.path } }), { env: { PATH: "/usr/bin:/bin", HOME: home } })
    expect(run.stdout.toString().trim()).toBe("function-ran")
  })

  test("a shell that cannot be captured keeps the login shell, and the failure is not retried at once", async () => {
    const environment = baseEnvironment(tmp())
    expect(await ensureSnapshot({ shell: "/nonexistent/sh", environment })).toBeUndefined()
    const policy = { login: true }
    expect(await snapshotPolicy({ shell: "/nonexistent/sh", policy, environment })).toBe(policy)
    expect(await snapshotPolicy({ shell: "/bin/sh", policy: { prefix: "x" }, environment })).toEqual({ prefix: "x" })
  })

  test("the shell tool with loginShell on sees the profile's variables and the prefix still runs", async () => {
    const home = homeWith({ ".profile": "export MC_SNAPSHOT_TEST=tool-ok\n" })
    const context = { ...makeContext({ cwd: tmp() }), environment: { ...baseEnvironment(home) }, shellPolicy: { login: true, prefix: "MC_PREFIX=yes" } }
    const result = await shell.execute({ command: "echo $MC_SNAPSHOT_TEST $MC_PREFIX" }, context)
    expect(result.output.trim()).toBe("tool-ok yes")
    const again = await shell.execute({ command: "echo $MC_SNAPSHOT_TEST" }, context)
    expect(again.output.trim()).toBe("tool-ok")
  })
})

describe("Windows shell choice", () => {
  const present = (...files: string[]) => (file: string) => files.includes(file)
  test("Git Bash is found in its install folders or next to git, never the WSL launcher", () => {
    expect(gitBashPath({ env: { ProgramFiles: "C:\\Program Files" }, which: () => null, exists: present("C:\\Program Files\\Git\\bin\\bash.exe") })).toBe("C:\\Program Files\\Git\\bin\\bash.exe")
    expect(gitBashPath({ env: { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }, which: () => null, exists: present("C:\\Users\\u\\AppData\\Local\\Programs\\Git\\bin\\bash.exe") })).toBe("C:\\Users\\u\\AppData\\Local\\Programs\\Git\\bin\\bash.exe")
    expect(gitBashPath({ env: {}, which: (name) => (name === "git" ? "D:\\tools\\Git\\cmd\\git.exe" : null), exists: present("D:\\tools\\Git\\bin\\bash.exe") })).toBe("D:\\tools\\Git\\bin\\bash.exe")
    expect(gitBashPath({ env: { MENDCODE_GIT_BASH: "C:\\Windows\\System32\\bash.exe" }, which: () => null, exists: () => true })).toBeUndefined()
    expect(gitBashPath({ env: {}, which: () => null, exists: () => false })).toBeUndefined()
  })

  test("Windows prefers Git Bash, then pwsh, powershell, ComSpec; other systems keep /bin/sh", () => {
    const found = (names: string[]) => (name: string) => (names.includes(name) ? `C:\\bin\\${name}.exe` : null)
    const env = { ProgramFiles: "C:\\Program Files" }
    const exists = present("C:\\Program Files\\Git\\bin\\bash.exe")
    expect(defaultShell({ platform: "win32", env, which: found(["pwsh"]), exists })).toBe("C:\\Program Files\\Git\\bin\\bash.exe")
    expect(defaultShell({ platform: "win32", env, which: found(["pwsh"]), exists: () => false })).toBe("C:\\bin\\pwsh.exe")
    expect(defaultShell({ platform: "linux", env, which: found(["pwsh"]), exists })).toBe("/bin/sh")
    expect(shellArgv({ shell: "C:\\Program Files\\Git\\bin\\bash.exe", command: "ls" })).toEqual(["C:\\Program Files\\Git\\bin\\bash.exe", "-c", "ls"])
  })
})

describe.skipIf(!posix)("what the snapshot must not change", () => {
  test("a variable the profile removes is removed from the commands too", async () => {
    const home = homeWith({ ".profile": "unset MC_REMOVED\nexport MC_ADDED=1\n" })
    const environment = { ...baseEnvironment(home), MC_REMOVED: "from the daemon" }
    const policy = await snapshotPolicy({ shell: "/bin/sh", policy: { login: true }, environment })
    expect(policy).toMatchObject({ login: false })
    const run = Bun.spawnSync(shellArgv({ shell: "/bin/sh", command: "echo \"[$MC_REMOVED][$MC_ADDED]\"", policy }), { env: environment as Record<string, string> })
    expect(run.stdout.toString().trim()).toBe("[][1]")
  })

  test("in a sandbox the profile is never run outside it: the login shell goes inside the wrapper", async () => {
    const home = homeWith({ ".profile": `echo ran >> "$HOME/ran"\n` })
    const { sandboxPolicy } = await import("../src")
    const cwd = tmp()
    const context = { ...makeContext({ cwd }), environment: { ...baseEnvironment(home) }, shellPolicy: { login: true }, sandbox: sandboxPolicy({ config: { mode: "read-only" }, cwd })! }
    await shell.execute({ command: "true" }, context)
    // The sandbox is read-only, so a profile that ran inside it left nothing; one run outside it would have left its line.
    expect(existsSync(path.join(home, "ran"))).toBe(false)  })

  test("a background command cancelled while the profile was read never starts", async () => {
    const home = homeWith({ ".profile": "sleep 0.3\n" })
    const abort = new AbortController()
    const started: unknown[] = []
    const context = { ...makeContext({ cwd: tmp(), signal: abort.signal }), environment: { ...baseEnvironment(home) }, shellPolicy: { login: true }, background: { start: (input: unknown) => { started.push(input); return { ok: false, message: "unused" } } } as never }
    const running = shell.execute({ command: "echo hi", background: true }, context)
    await Bun.sleep(50)
    abort.abort()
    expect((await running).isError).toBe(true)
    expect(started).toEqual([])
  })
})
