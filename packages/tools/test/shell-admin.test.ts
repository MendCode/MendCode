import { describe, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { existsSync, readdirSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { privilegeRefusal } from "../src/agent-origin"
import { bindElevated, sameBinding } from "../src/elevated/binding"
import { dialogName, elevationMethod, methodArgv, rootArgv, runElevated, type ElevationLauncher } from "../src/elevated/runner"
import shell from "../src/tools/shell"
import shellAdmin from "../src/tools/shell_admin"
import { makeContext, useTempDir } from "./helpers"

const temp = useTempDir()

/**
 * Never elevates: runs the root argv as this user, exactly as the system's launcher would hand it to root. So every test exercises
 * the real root-side script (folder, copy, hash check, fixed environment, watcher) without a password or a dialog.
 */
function fakeLauncher(log: string[][] = [], failure?: { code: number; stderr: string }): ElevationLauncher {
  return {
    dialog: "the test's fake dialog",
    launch({ argv, stdout }) {
      log.push(argv)
      if (failure) return { exited: Promise.resolve(failure), stop() {} }
      const child = spawn(argv[0]!, argv.slice(1), { stdio: ["ignore", stdout, stdout] })
      return { exited: new Promise((resolve) => child.once("exit", (code) => resolve({ code: code ?? -1, stderr: "" }))), stop: () => child.kill("SIGTERM") }
    },
  }
}

function program(root: string, name: string, body: string) {
  const file = path.join(root, name)
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  return file
}

/** Root's private folders this file's runs left in /tmp (another run on the machine may hold its own meanwhile). */
const before = new Set(readdirSync("/tmp"))
const leftovers = () => readdirSync("/tmp").filter((name) => name.startsWith("mendcode-admin.") && !before.has(name))
const idle = new AbortController().signal

describe("the agent's shell refuses commands that ask for an administrator's password, naming shell_admin", () => {
  test.each([
    "sudo ./out/tool --limited x",
    "sudo -u root id",
    "env FOO=1 sudo ls",
    "nohup sudo make install",
    "bash -c 'sudo ls /root'",
    "echo $(sudo cat /etc/shadow)",
    "eval sudo id",
    "/usr/bin/sudo id",
    "pkexec id",
    "su -c id",
    "doas id",
    "echo hunter2 | sudo -S id",
    "osascript -e 'do shell script \"id\" with administrator privileges'",
  ])("%s", (command) => {
    const refusal = privilegeRefusal(command)
    expect(refusal).toContain("needs admin rights")
    expect(refusal).toContain("shell_admin")
    expect(refusal).not.toContain("terminal and run")
  })

  test.each(["sudo -n systemctl restart app", "sudo --non-interactive id", "doas -n id", "echo sudo", "grep -r sudo docs", "ls -la", "git commit -m 'sudo is refused'"])("%s runs", (command) => {
    expect(privilegeRefusal(command)).toBeUndefined()
  })

  test("the shell tool answers the refusal and starts nothing; the user's own `!sudo` is theirs", async () => {
    const root = realpathSync(temp())
    const marker = path.join(root, "ran")
    const refused = await shell.execute({ command: `sudo touch ${marker}` }, makeContext({ cwd: root }))
    expect(refused.isError).toBe(true)
    expect(refused.output).toContain("Call shell_admin instead")
    expect(existsSync(marker)).toBe(false)
    expect(privilegeRefusal(`sudo -n true && touch ${marker}`)).toBeUndefined()
  })
})

describe("an approval binds the exact program bytes, argv, folder and environment", () => {
  test("a bare name resolves on the fixed root PATH, never the agent's", async () => {
    const root = realpathSync(temp())
    program(root, "true", "echo planted")
    const bound = await bindElevated({ argv: ["true"], cwd: root })
    expect(bound.ok).toBe(true)
    if (!bound.ok) return
    expect(path.dirname(bound.binding.program)).not.toBe(root)
    expect(bound.binding.env.PATH).not.toContain("homebrew")
    expect(bound.binding.copy).toBe(false)
  })

  test("a program this account can write is marked for a private copy, and a change after the card is a different binding", async () => {
    const root = realpathSync(temp())
    const file = program(root, "tool", "echo one")
    const first = await bindElevated({ argv: ["./tool", "--limited", `${root}/x`], cwd: root })
    expect(first.ok && first.binding.copy).toBe(true)
    writeFileSync(file, "#!/bin/sh\necho two\n")
    const second = await bindElevated({ argv: ["./tool", "--limited", `${root}/x`], cwd: root })
    if (!first.ok || !second.ok) throw new Error("bind failed")
    expect(sameBinding(first.binding, second.binding)).toBe(false)
    const third = await bindElevated({ argv: ["./tool", "--limited", `${root}/y`], cwd: root })
    expect(third.ok && sameBinding(second.binding, third.binding)).toBe(false)
  })

  test("a missing program or folder says why and binds nothing", async () => {
    const root = realpathSync(temp())
    expect(await bindElevated({ argv: ["./missing"], cwd: root })).toMatchObject({ ok: false })
    expect(await bindElevated({ argv: ["no-such-program-anywhere"], cwd: root })).toMatchObject({ ok: false, error: expect.stringContaining("give its full path") })
    expect(await bindElevated({ argv: ["true"], cwd: path.join(root, "gone") })).toMatchObject({ ok: false })
  })
})

describe("the root side runs only what was approved, fenced, and leaves nothing behind", () => {
  test("output and exit come back like shell; the environment is the fixed one; argv is not reparsed by a shell", async () => {
    const root = realpathSync(temp())
    program(root, "show", 'printf "%s|" "$@"; echo; env | sort; exit 3')
    const bound = await bindElevated({ argv: ["./show", "a b", "$(id)", "; rm -rf /"], cwd: root })
    if (!bound.ok) throw new Error(bound.error)
    const outcome = await runElevated({ binding: bound.binding, launcher: fakeLauncher(), timeoutMs: 10_000, signal: idle, prompt: "test" })
    expect(outcome.output).toContain("a b|$(id)|; rm -rf /|")
    expect(outcome.output).toContain(`PATH=${bound.binding.env.PATH}`)
    expect(outcome.output).not.toContain("MENDCODE")
    expect(outcome.output.trimEnd().endsWith("[exit 3]")).toBe(true)
    expect(outcome).toMatchObject({ isError: true, status: "exit", exitCode: 3 })
  })

  test("a program this account can write runs from root's private copy, checked against the approved hash", async () => {
    const root = realpathSync(temp())
    program(root, "where", 'echo "$0"; pwd')
    const bound = await bindElevated({ argv: ["./where"], cwd: root })
    if (!bound.ok) throw new Error(bound.error)
    const outcome = await runElevated({ binding: bound.binding, launcher: fakeLauncher(), timeoutMs: 10_000, signal: idle, prompt: "test" })
    expect(outcome).toMatchObject({ isError: false, status: "exit", exitCode: 0 })
    // Root's own home when it can write there (a real run), else /tmp (this unelevated test).
    expect(outcome.output).toMatch(/mendcode-admin\.\w+\/program/)
    expect(outcome.output).not.toContain(`${root}/where`)
    expect(outcome.output).toContain(root)
    expect(leftovers()).toEqual([])
  })

  test("a program swapped after the approval runs nothing", async () => {
    const root = realpathSync(temp())
    const marker = path.join(root, "ran")
    const file = program(root, "tool", "echo approved")
    const bound = await bindElevated({ argv: ["./tool"], cwd: root })
    if (!bound.ok) throw new Error(bound.error)
    writeFileSync(file, `#!/bin/sh\ntouch ${marker}\n`)
    const outcome = await runElevated({ binding: bound.binding, launcher: fakeLauncher(), timeoutMs: 10_000, signal: idle, prompt: "test" })
    expect(outcome).toMatchObject({ isError: true, status: "changed" })
    expect(outcome.output).toContain("changed after it was approved; nothing ran")
    expect(existsSync(marker)).toBe(false)
  })

  test("a script handed to an interpreter is bound too: changed while the dialog is open, it never runs", async () => {
    const root = realpathSync(temp())
    const marker = path.join(root, "ran")
    writeFileSync(path.join(root, "install.sh"), "echo approved\n")
    const bound = await bindElevated({ argv: ["/bin/sh", "install.sh"], cwd: root })
    if (!bound.ok) throw new Error(bound.error)
    expect(bound.binding.files).toEqual([{ word: "install.sh", sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }])
    writeFileSync(path.join(root, "install.sh"), `touch ${marker}\n`)
    const outcome = await runElevated({ binding: bound.binding, launcher: fakeLauncher(), timeoutMs: 10_000, signal: idle, prompt: "test" })
    expect(outcome).toMatchObject({ isError: true, status: "changed" })
    expect(outcome.output).toContain("install.sh changed after it was approved; nothing ran")
    expect(existsSync(marker)).toBe(false)
    // Unchanged, it runs.
    writeFileSync(path.join(root, "install.sh"), "echo approved\n")
    const again = await runElevated({ binding: bound.binding, launcher: fakeLauncher(), timeoutMs: 10_000, signal: idle, prompt: "test" })
    expect(again).toMatchObject({ isError: false, output: "approved" })
  })

  test("the time limit stops the command and what it started", async () => {
    const root = realpathSync(temp())
    const marker = path.join(root, "late")
    program(root, "slow", `(sleep 4; touch ${marker}) & sleep 30`)
    const bound = await bindElevated({ argv: ["./slow"], cwd: root })
    if (!bound.ok) throw new Error(bound.error)
    const started = Date.now()
    const outcome = await runElevated({ binding: bound.binding, launcher: fakeLauncher(), timeoutMs: 1_000, signal: idle, prompt: "test" })
    expect(outcome).toMatchObject({ isError: true, status: "timeout" })
    expect(outcome.output).toContain("[timed out after 1000 ms]")
    expect(Date.now() - started).toBeLessThan(8_000)
    await Bun.sleep(4_500)
    expect(existsSync(marker)).toBe(false)
  }, 20_000)

  test("what the command leaves running when it returns is stopped, also when it ignores the request to end", async () => {
    const root = realpathSync(temp())
    const marker = path.join(root, "late")
    program(root, "leaves", `(trap '' TERM; sleep 4; touch ${marker}) & sleep 0.3; echo returned`)
    const bound = await bindElevated({ argv: ["./leaves"], cwd: root })
    if (!bound.ok) throw new Error(bound.error)
    const outcome = await runElevated({ binding: bound.binding, launcher: fakeLauncher(), timeoutMs: 30_000, signal: idle, prompt: "test" })
    expect(outcome).toMatchObject({ isError: false, status: "exit" })
    expect(outcome.output).toContain("returned")
    await Bun.sleep(4_500)
    expect(existsSync(marker)).toBe(false)
  }, 20_000)

  test("a background process that ignores the request to end is stopped at the time limit too", async () => {
    const root = realpathSync(temp())
    const marker = path.join(root, "late")
    program(root, "stubborn", `(trap '' TERM; sleep 5; touch ${marker}) & sleep 30`)
    const bound = await bindElevated({ argv: ["./stubborn"], cwd: root })
    if (!bound.ok) throw new Error(bound.error)
    expect((await runElevated({ binding: bound.binding, launcher: fakeLauncher(), timeoutMs: 1_000, signal: idle, prompt: "test" })).status).toBe("timeout")
    await Bun.sleep(5_000)
    expect(existsSync(marker)).toBe(false)
  }, 20_000)

  test("cancelling the turn stops it at once", async () => {
    const root = realpathSync(temp())
    program(root, "slow", "echo started; sleep 30")
    const bound = await bindElevated({ argv: ["./slow"], cwd: root })
    if (!bound.ok) throw new Error(bound.error)
    const abort = new AbortController()
    const live: string[] = []
    setTimeout(() => abort.abort(), 700)
    const outcome = await runElevated({ binding: bound.binding, launcher: fakeLauncher(), timeoutMs: 60_000, signal: abort.signal, onOutput: (text) => live.push(text), prompt: "test" })
    expect(outcome).toMatchObject({ isError: true, status: "cancelled" })
    expect(outcome.output).toContain("started")
    expect(live.join("")).toContain("started")
  }, 15_000)

  test("when MendCode's process is gone the command stops", async () => {
    const root = realpathSync(temp())
    program(root, "slow", "sleep 30")
    const bound = await bindElevated({ argv: ["./slow"], cwd: root })
    if (!bound.ok) throw new Error(bound.error)
    const gone = spawn("/bin/sh", ["-c", "exit 0"])
    await new Promise((resolve) => gone.once("exit", resolve))
    const outcome = await runElevated({ binding: bound.binding, launcher: fakeLauncher(), timeoutMs: 60_000, signal: idle, owner: gone.pid!, prompt: "test" })
    expect(outcome.status).toBe("cancelled")
  }, 15_000)

  test.skipIf(!existsSync("/bin/dash"))("the script works under dash, Linux's /bin/sh: copy, hash check, cancel", async () => {
    const root = realpathSync(temp())
    program(root, "slow", 'echo "from $0"; sleep 30')
    const bound = await bindElevated({ argv: ["./slow"], cwd: root })
    if (!bound.ok) throw new Error(bound.error)
    const dash: ElevationLauncher = { dialog: "dash", launch: (input) => fakeLauncher().launch({ ...input, argv: ["/bin/dash", ...input.argv.slice(1)] }) }
    const abort = new AbortController()
    setTimeout(() => abort.abort(), 800)
    const outcome = await runElevated({ binding: bound.binding, launcher: dash, timeoutMs: 60_000, signal: abort.signal, prompt: "test" })
    expect(outcome.status).toBe("cancelled")
    expect(outcome.output).toMatch(/from \S*mendcode-admin\.\w+\/program\n\[cancelled\]$/)
    expect(leftovers()).toEqual([])
  }, 15_000)

  test("a dialog the user cancels or fails runs nothing and says so", async () => {
    const root = realpathSync(temp())
    const bound = await bindElevated({ argv: ["true"], cwd: root })
    if (!bound.ok) throw new Error(bound.error)
    const cancelled = await runElevated({ binding: bound.binding, launcher: fakeLauncher([], { code: 1, stderr: "execution error: User canceled. (-128)" }), timeoutMs: 5_000, signal: idle, prompt: "test" })
    expect(cancelled).toMatchObject({ isError: true, status: "denied" })
    expect(cancelled.output).toContain("the admin dialog was cancelled; nothing ran")
    const failed = await runElevated({ binding: bound.binding, launcher: fakeLauncher([], { code: 1, stderr: "sudo: 3 incorrect password attempts" }), timeoutMs: 5_000, signal: idle, prompt: "test" })
    expect(failed.output).toContain("authentication failed")
  })
})

describe("the system's own dialog, or a clear refusal", () => {
  const rootOwned = (present: readonly string[]) => (file: string) => present.includes(file)

  test("macOS uses osascript's administrator privileges, with the command quoted for /bin/sh and no password anywhere", () => {
    const method = elevationMethod({ platform: "darwin", environment: {}, usable: rootOwned(["/usr/bin/osascript"]) })
    expect(method).toEqual({ kind: "macos" })
    const argv = methodArgv({ kind: "macos" }, ["/bin/sh", "-c", "echo 'x'", "a b"], "prompt")
    expect(argv.slice(0, 2)).toEqual(["/usr/bin/osascript", "-e"])
    expect(argv.join(" ")).toContain("with administrator privileges without altering line endings")
    expect(argv.at(-2)).toBe(`/bin/sh -c 'echo '\\''x'\\''' 'a b'`)
    expect(dialogName({ kind: "macos" })).toContain("macOS")
  })

  test("Linux with a desktop: pkexec first, then a root-owned askpass with sudo -A -k (no ticket)", () => {
    const desktop = { DISPLAY: ":0" }
    expect(elevationMethod({ platform: "linux", environment: desktop, usable: rootOwned(["/usr/bin/pkexec"]) })).toEqual({ kind: "pkexec", program: "/usr/bin/pkexec" })
    const askpass = elevationMethod({ platform: "linux", environment: { ...desktop, SUDO_ASKPASS: "/usr/lib/ssh/x11-ssh-askpass" }, usable: rootOwned(["/usr/lib/ssh/x11-ssh-askpass", "/usr/bin/sudo"]) })
    expect(askpass).toEqual({ kind: "askpass", sudo: "/usr/bin/sudo", askpass: "/usr/lib/ssh/x11-ssh-askpass" })
    expect(methodArgv(askpass as never, ["/bin/sh"], "p")).toEqual(["/usr/bin/sudo", "-A", "-k", "--", "/bin/sh"])
    // An askpass this account could change would see the password: never used.
    expect(elevationMethod({ platform: "linux", environment: { ...desktop, SUDO_ASKPASS: "/home/u/askpass" }, usable: rootOwned(["/usr/bin/sudo"]) })).toHaveProperty("refusal")
  })

  test("a remote or headless Linux session is refused with what the user can do", () => {
    const remote = elevationMethod({ platform: "linux", environment: { SSH_CONNECTION: "1 2 3 4", DISPLAY: "localhost:10" }, usable: () => true })
    expect(remote).toHaveProperty("refusal", expect.stringContaining("remote SSH session"))
    expect((remote as { refusal: string }).refusal).toContain("NOPASSWD")
    expect(elevationMethod({ platform: "darwin", environment: { SSH_CONNECTION: "1 2 3 4" }, usable: () => true })).toHaveProperty("refusal", expect.stringContaining("remote SSH session"))
    expect(elevationMethod({ platform: "darwin", environment: { SSH_TTY: "/dev/ttys001" }, usable: () => true })).toHaveProperty("refusal")
    expect(elevationMethod({ platform: "linux", environment: {}, usable: () => true })).toHaveProperty("refusal", expect.stringContaining("no DISPLAY"))
    expect(elevationMethod({ platform: "win32", environment: {}, usable: () => true })).toHaveProperty("refusal")
  })

  test("root's argv carries the binding and a per-run mark, never the agent's environment", async () => {
    const root = realpathSync(temp())
    const bound = await bindElevated({ argv: ["true", "x"], cwd: root })
    if (!bound.ok) throw new Error(bound.error)
    const argv = rootArgv({ binding: bound.binding, dir: tmpdir(), timeoutMs: 1_000, owner: 1, mark: "m" })
    expect(argv.slice(0, 2)).toEqual(["/bin/sh", "-c"])
    expect(argv.slice(4)).toEqual([root, "5", tmpdir(), bound.binding.sha256, "0", "1", bound.binding.env.PATH!, bound.binding.env.HOME!, "m", "0", bound.binding.program, "x"])
  })
})

describe("shell_admin: one card per call, for the user's own local turn only", () => {
  const args = (root: string) => ({ argv: ["./tool", "--limited", `${root}/x`], reason: "load the test driver", workdir: root })

  test("a turn the user did not type locally (sub-agent, remote, loop) is refused before any card", () => {
    expect(shellAdmin.refusalFor!(args("/r"), { attended: false })).toContain("only the main agent")
    expect(shellAdmin.refusalFor!(args("/r"), {})).toContain("only the main agent")
    expect(shellAdmin.refusalFor!(args("/r"), { attended: true })).toBeUndefined()
    expect(shellAdmin.approval).toBe("always")
  })

  test("the card shows the exact command, program hash, folder, environment and reason; the run matches it", async () => {
    const root = realpathSync(temp())
    program(root, "tool", 'echo "ran $*"')
    const log: string[][] = []
    const context = { ...makeContext({ cwd: root }), attended: true, elevation: fakeLauncher(log) }
    const card = (await shellAdmin.preview!(args(root), context))!
    expect(card).toContain(`Command: ./tool --limited ${root}/x`)
    expect(card).toContain(`Program: ${root}/tool`)
    expect(card).toMatch(/sha256: [0-9a-f]{64}/)
    expect(card).toContain("Why: load the test driver")
    expect(card).toContain("MendCode never sees it")
    const result = await shellAdmin.execute(args(root), context)
    expect(result).toMatchObject({ isError: false })
    expect(result.output).toContain(`ran --limited ${root}/x`)
    expect(log).toHaveLength(1)
    // The card is used once: the same call again needs a new card.
    const again = await shellAdmin.execute(args(root), context)
    expect(again.output).toContain("not shown on an approval card")
    expect(log).toHaveLength(1)
  })

  test("a program changed between the card and the run never reaches root", async () => {
    const root = realpathSync(temp())
    const file = program(root, "tool", "echo approved")
    const log: string[][] = []
    const context = { ...makeContext({ cwd: root }), attended: true, elevation: fakeLauncher(log) }
    await shellAdmin.preview!(args(root), context)
    writeFileSync(file, "#!/bin/sh\necho swapped\n")
    const result = await shellAdmin.execute(args(root), context)
    expect(result.isError).toBe(true)
    expect(result.output).toContain("changed after the user approved them; nothing ran")
    expect(log).toHaveLength(0)
  })

  test("the same command asked by another call keeps its own card: each runs only what its card showed", async () => {
    const root = realpathSync(temp())
    const file = program(root, "tool", "echo approved")
    const log: string[][] = []
    const call = (callId: string) => ({ ...makeContext({ cwd: root }), callId, attended: true, elevation: fakeLauncher(log) })
    await shellAdmin.preview!(args(root), call("a"))
    writeFileSync(file, "#!/bin/sh\necho swapped\n")
    await shellAdmin.preview!(args(root), call("b"))
    expect((await shellAdmin.execute(args(root), call("a"))).output).toContain("changed after the user approved them; nothing ran")
    expect(log).toHaveLength(0)
    expect((await shellAdmin.execute(args(root), call("b"))).output).toContain("swapped")
  })

  test("execute refuses an unattended turn even with a card", async () => {
    const root = realpathSync(temp())
    program(root, "tool", "echo x")
    const log: string[][] = []
    const context = { ...makeContext({ cwd: root }), attended: true, elevation: fakeLauncher(log) }
    await shellAdmin.preview!(args(root), context)
    const result = await shellAdmin.execute(args(root), { ...context, attended: false })
    expect(result.output).toContain("only the main agent")
    expect(log).toHaveLength(0)
  })
})
