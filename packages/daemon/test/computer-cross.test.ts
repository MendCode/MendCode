import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { helperOptions } from "../src/computer-helpers"
import { ensureLinuxHelper } from "../src/computer-linux"
import { compileArguments } from "../src/computer-windows"

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const temporary = () => { const dir = mkdtempSync(path.join(tmpdir(), "mc-cu-cross-")); dirs.push(dir); return dir }
// Windows has no use for the Linux helper, and its python3 may be the Store's placeholder.
const python = process.platform === "win32" ? null : Bun.which("python3")
const script = path.join(import.meta.dir, "../assets/computer-linux.py")

/** Request lines into the Linux helper, its answers out, under the environment given (no display unless one is set). */
async function ask(env: Record<string, string>, ...requests: string[]) {
  const child = Bun.spawn([python!, "-I", "-u", script], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env } })
  child.stdin.write(requests.map((line) => line + "\n").join(""))
  await child.stdin.end()
  const out = await new Response(child.stdout).text()
  await child.exited
  return out.trim().split("\n").map((line) => JSON.parse(line) as { ok: boolean; value?: unknown; error?: string; delivery?: string })
}

test("each system gets its own helper; a system without one gets none", () => {
  for (const platform of ["darwin", "linux", "win32"]) {
    const options = helperOptions(platform, "/data")
    expect(typeof options.ensure).toBe("function")
    expect(typeof options.launch).toBe("function")
  }
  expect(helperOptions("freebsd", "/data")).toEqual({})
})

test("the Windows helper is built by the Framework's csc with UI Automation, WinForms and GDI+ references", () => {
  const argv = compileArguments("C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe", "C:\\t\\computer.cs", "C:\\t\\helper.exe")
  expect(argv[0]).toEndWith("csc.exe")
  expect(argv).toContain("/out:C:\\t\\helper.exe")
  expect(argv).toContain("/r:C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\WPF\\UIAutomationClient.dll")
  expect(argv).toContain("/r:System.Web.Extensions.dll")
  expect(argv.at(-1)).toBe("C:\\t\\computer.cs")
})

test.skipIf(!python)("the Linux helper is written once per version, private to the user, and older versions are removed", async () => {
  const dir = temporary()
  const folder = path.join(dir, "computer-native")
  const first = await ensureLinuxHelper(dir, new AbortController().signal)
  expect(path.dirname(first)).toBe(folder)
  expect(statSync(first).mode & 0o777).toBe(0o600)
  writeFileSync(path.join(folder, "mendcode-computer-0000000000000000.py"), "old")
  rmSync(first)
  const second = await ensureLinuxHelper(dir, new AbortController().signal)
  expect(second).toBe(first)
  expect(readdirSync(folder).filter((name) => name.endsWith(".py"))).toEqual([path.basename(first)])
})

test.skipIf(!python)("without a display the Linux helper answers, lists nothing and refuses input and screenshots with nothing sent", async () => {
  const [ping, apps, indicator, capture, invalid] = await ask({}, `{"method":"ping"}`, `{"method":"apps"}`, `{"method":"indicator","visible":true}`, `{"method":"capture","path":"/nonexistent","max":1280}`, "not json")
  expect(ping).toMatchObject({ ok: true, value: { x11: false, wayland: false, trusted: true } })
  expect(apps).toEqual({ ok: true, value: [] })
  expect(indicator).toMatchObject({ ok: false, delivery: "not_delivered" })
  expect(indicator!.error).toContain("X11")
  expect(capture).toMatchObject({ ok: false, delivery: "not_delivered" })
  expect(invalid).toMatchObject({ ok: false, error: "Invalid bounded JSON request" })
})

test.skipIf(!python)("under Wayland the Linux helper says plainly that control and screenshots are not supported yet", async () => {
  const [ping, indicator, capture] = await ask({ XDG_SESSION_TYPE: "wayland", WAYLAND_DISPLAY: "wayland-0" }, `{"method":"ping"}`, `{"method":"indicator","visible":true}`, `{"method":"capture","path":"/nonexistent","max":1280}`)
  expect(ping).toMatchObject({ ok: true, value: { wayland: true, x11: false } })
  for (const refused of [indicator, capture]) {
    expect(refused).toMatchObject({ ok: false, delivery: "not_delivered" })
    expect(refused!.error).toContain("not supported on Wayland yet")
  }
})

test.skipIf(!python)("the Linux helper refuses actions before any control indicator and an unknown method", async () => {
  const [action, unknown, reopen] = await ask({}, `{"method":"action","target":{"pid":1,"bundleID":"x"},"input":{"nodeID":"0.1","action":"press"}}`, `{"method":"nope"}`, `{"method":"reopen","target":{}}`)
  expect(action).toMatchObject({ ok: false, delivery: "not_delivered" })
  expect(action!.error).toContain("indicator")
  expect(unknown).toMatchObject({ ok: false, error: "Unknown native method" })
  expect(reopen!.error).toContain("macOS only")
})
