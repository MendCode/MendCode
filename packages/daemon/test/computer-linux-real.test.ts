import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { driveProbe } from "./computer-real-drive"

// A real X11 desktop with AT-SPI (CI: Xvfb, a window manager and a D-Bus session; see .github/workflows/computer-cross.yml). Opt-in,
// because it opens a window and sends real input: MENDCODE_COMPUTER_REAL=1.
const real = process.platform === "linux" && process.env.MENDCODE_COMPUTER_REAL === "1"

const PROBE = `import gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gtk, GLib
GLib.set_prgname("mendcode-probe")
window = Gtk.Window(title="MendCode Probe")
box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
name = Gtk.Entry()
name.get_accessible().set_name("Name")
secret = Gtk.Entry()
secret.set_visibility(False)
secret.get_accessible().set_name("Secret")
add = Gtk.Button(label="Add")
result = Gtk.Label(label="Result: none")
clicks = Gtk.Label(label="Clicks: 0")
events = Gtk.EventBox()
events.add(clicks)
count = [0]
def clicked(_widget, _event):
    count[0] += 1
    clicks.set_text("Clicks: %d" % count[0])
events.connect("button-press-event", clicked)
add.connect("clicked", lambda _button: result.set_text("Result: " + name.get_text()))
for widget in (name, secret, add, result, events):
    box.pack_start(widget, False, False, 0)
window.add(box)
window.set_default_size(360, 240)
window.connect("destroy", Gtk.main_quit)
window.show_all()
window.present()
Gtk.main()
`

const dir = mkdtempSync(path.join(tmpdir(), "mc-cu-linux-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** The X pointer: moved to a point first, then read, by a one-off python3 that talks to the X server itself. */
function pointer(moveTo?: [number, number]) {
  const code = `import ctypes
x = ctypes.CDLL("libX11.so.6"); x.XOpenDisplay.restype = ctypes.c_void_p; d = x.XOpenDisplay(None)
x.XDefaultRootWindow.restype = ctypes.c_ulong; x.XDefaultRootWindow.argtypes = [ctypes.c_void_p]; r = x.XDefaultRootWindow(d)
${moveTo ? `x.XWarpPointer.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong] + [ctypes.c_int] * 2 + [ctypes.c_uint] * 2 + [ctypes.c_int] * 2; x.XWarpPointer(d, 0, r, 0, 0, 0, 0, ${moveTo[0]}, ${moveTo[1]})` : ""}
x.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]; x.XSync(d, 0)
v = [ctypes.c_ulong(), ctypes.c_ulong(), ctypes.c_int(), ctypes.c_int(), ctypes.c_int(), ctypes.c_int(), ctypes.c_uint()]
x.XQueryPointer.argtypes = [ctypes.c_void_p, ctypes.c_ulong] + [ctypes.c_void_p] * 7; x.XQueryPointer(d, r, *[ctypes.byref(i) for i in v])
print(v[2].value, v[3].value)`
  return Bun.spawnSync(["python3", "-c", code]).stdout.toString().trim()
}

/** Waits until the app's window is on the screen: on a busy machine a GTK app takes more than a couple of seconds. */
async function shown(bundleID: string) {
  const { createComputerControl } = await import("../src/computer")
  const control = createComputerControl({ hasSession: () => true } as never, dir, { enabled: true, platform: "linux" })
  const port = control.port("session-waiting" as never)
  try {
    for (const until = Date.now() + 20_000; Date.now() < until; await Bun.sleep(200)) {
      const apps = await port.session!({ action: "apps" }, AbortSignal.timeout(10_000))
      if (!apps.isError && (JSON.parse(apps.output).apps as { bundleID: string }[]).some((app) => app.bundleID === bundleID)) break
    }
  } finally { control.stop() }
  // Drawn, in front and known to the accessibility bus.
  await Bun.sleep(1000)
}

test.skipIf(!real)("a real GTK app on X11 is listed, observed through AT-SPI and driven by text, presses, pointer and keys", async () => {
  const script = path.join(dir, "mendcode-probe.py")
  writeFileSync(script, PROBE)
  const probe = Bun.spawn(["python3", script], { stdout: "ignore", stderr: "inherit" })
  try {
    await shown("mendcode-probe.py")
    expect(pointer([5, 5])).toBe("5 5")
    const report = await driveProbe({ dir, platform: "linux", bundleID: "mendcode-probe.py" })
    // Every click went through the user's own pointer, and it is back where it was.
    expect(pointer()).toBe("5 5")
    console.log(JSON.stringify(report, null, 2))
    const code = report.code as Record<string, unknown>
    expect(report.apps).toContain("mendcode-probe.py")
    expect(String(report.tree)).toContain("\"Add\"")
    expect(String(report.tree)).toContain("SecureTextField (secure)")
    expect(String(report.tree)).not.toContain("Secret")
    expect(code.result).toBe(true)
    expect(String(code.afterTyping)).toContain("!é")
    expect(String(code.secretKey)).toContain("secure field")
    expect(code.clicks).toBe(true)
    expect(String(code.afterKeys).length).toBe(String(code.afterTyping).length - 1)
    expect(report.capture).toMatchObject({ width: expect.any(Number), height: expect.any(Number), keyboardControlAvailable: true })
    expect(String(report.key)).toContain("\"sent\":true")
    expect(report.windowShot).toMatchObject({ region: "the observed window" })
  } finally {
    probe.kill()
    await probe.exited
  }
}, 120_000)

/** A window of another app kept over everything, which never takes the focus. With `--through`, clicks pass through it (no window manager frame and an empty input shape, like the in-control badge). */
const COVER = `import gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gtk
import sys
through = "--through" in sys.argv
window = Gtk.Window(title="Cover", type=Gtk.WindowType.POPUP if through else Gtk.WindowType.TOPLEVEL)
window.set_accept_focus(False)
window.set_focus_on_map(False)
window.set_keep_above(True)
window.set_decorated(False)
window.set_default_size(1280, 800)
window.move(0, 0)
window.show_all()
if through:
    import ctypes
    gi.require_version("GdkX11", "3.0")
    from gi.repository import Gdk, GdkX11
    x11, xext = ctypes.CDLL("libX11.so.6"), ctypes.CDLL("libXext.so.6")
    x11.XOpenDisplay.restype = ctypes.c_void_p
    display = ctypes.c_void_p(x11.XOpenDisplay(None))
    xext.XShapeCombineRectangles(display, ctypes.c_ulong(window.get_window().get_xid()), 2, 0, 0, None, 0, 0, 0)
    x11.XSync(display, 0)
    Gdk.Display.get_default().sync()
    print("visible" if window.get_window().is_viewable() else "hidden", flush=True)
Gtk.main()
`

test.skipIf(!real)("a click is refused while another app's window covers the point, and a key while the app tells nothing of its fields", async () => {
  const app = path.join(dir, "probe-covered.py"), cover = path.join(dir, "probe-cover.py"), mute = path.join(dir, "probe-mute.py")
  writeFileSync(app, PROBE)
  writeFileSync(cover, COVER)
  writeFileSync(mute, PROBE)
  const children: Bun.Subprocess[] = [Bun.spawn(["python3", app], { stdout: "ignore", stderr: "ignore" })]
  const { createComputerControl } = await import("../src/computer")
  const control = createComputerControl({ hasSession: () => true } as never, dir, { enabled: true, platform: "linux" })
  const run = async (bundleID: string, code: string) => {
    const port = control.port(`session-${bundleID}` as never)
    const started = await port.session!({ action: "start", mode: "control", bundleID }, AbortSignal.timeout(30_000), { sourceId: "real", text: "drive it", approve: async () => true })
    const computerSessionID = JSON.parse(started.output).computerSessionID as string
    const ran = await port.code!({ computerSessionID, code }, AbortSignal.timeout(30_000))
    await port.session!({ action: "stop", computerSessionID } as never, AbortSignal.timeout(30_000), { sourceId: "real", text: "", approve: async () => true }).catch(() => undefined)
    return JSON.parse(ran.output).value as Record<string, string>
  }
  const click = `const list = await tools.observe({}); const node = list.nodes.find((item) => item.name.startsWith('Clicks'))
    let click; try { click = JSON.stringify(await tools.click({ nodeID: node.id })) } catch (error) { click = 'error: ' + error.message }
    const after = (await tools.observe({})).nodes.find((item) => item.name.startsWith('Clicks')).name
    return { click, after }`
  try {
    await shown("probe-covered.py")
    expect(await run("probe-covered.py", click)).toMatchObject({ after: "Clicks: 1" })
    const through = Bun.spawn(["python3", cover, "--through"], { stdout: "pipe", stderr: "inherit" })
    children.push(through)
    expect(new TextDecoder().decode((await through.stdout.getReader().read()).value)).toBe("visible\n")
    // Past the double-click time, or GTK reports this click and the one before as a double click too.
    await Bun.sleep(1000)
    // A window that clicks pass through covers nothing.
    expect(await run("probe-covered.py", click)).toMatchObject({ after: "Clicks: 2" })
    expect(through.exitCode).toBe(null)
    through.kill()
    await through.exited
    children.push(Bun.spawn(["python3", cover], { stdout: "ignore", stderr: "ignore" }))
    await Bun.sleep(2000)
    const covered = await run("probe-covered.py", click)
    expect(covered.click).toContain("covers this point")
    expect(covered.after).toBe("Clicks: 2")
    for (const child of children.splice(0)) { child.kill(); await child.exited }
    children.push(Bun.spawn(["python3", mute], { stdout: "ignore", stderr: "ignore", env: { ...process.env, NO_AT_BRIDGE: "1" } }))
    await shown("probe-mute.py")
    const key = await run("probe-mute.py", `const list = await tools.observe({})
      try { return { key: JSON.stringify(await tools.key({ nodeID: list.nodes[0].id, key: 'end' })) } } catch (error) { return { key: 'error: ' + error.message } }`)
    expect(key.key).toContain("does not say which field has it")
  } finally {
    control.stop()
    for (const child of children) { child.kill(); await child.exited }
  }
}, 120_000)

test.skipIf(!real)("with another app in front, real input to the bound app is refused with nothing sent, and setValue still works behind", async () => {
  const back = path.join(dir, "probe-behind.py"), front = path.join(dir, "probe-front.py")
  writeFileSync(back, PROBE)
  writeFileSync(front, PROBE)
  const first = Bun.spawn(["python3", back], { stdout: "ignore", stderr: "ignore" })
  await shown("probe-behind.py")
  const second = Bun.spawn(["python3", front], { stdout: "ignore", stderr: "ignore" })
  const { createComputerControl } = await import("../src/computer")
  const control = createComputerControl({ hasSession: () => true } as never, dir, { enabled: true, platform: "linux" })
  try {
    await shown("probe-front.py")
    const port = control.port("session-behind" as never)
    const started = await port.session!({ action: "start", mode: "control", bundleID: "probe-behind.py" }, AbortSignal.timeout(30_000), { sourceId: "real", text: "drive it", approve: async () => true })
    const computerSessionID = JSON.parse(started.output).computerSessionID as string
    const ran = await port.code!({ computerSessionID, code: `
      let key; try { key = await tools.key({ name: 'Name', key: 'end' }) } catch (error) { key = 'error: ' + error.message }
      const set = await tools.setValue({ name: 'Name', value: 'behind' })
      return { key: typeof key === 'string' ? key : JSON.stringify(key), set: set.verified }
    ` }, AbortSignal.timeout(30_000))
    const value = JSON.parse(ran.output).value as { key: string; set: boolean }
    console.log(JSON.stringify(value))
    expect(value.key).toContain("in front")
    expect(value.key).toContain("not delivered")
    expect(value.set).toBe(true)
  } finally {
    control.stop()
    first.kill(); second.kill()
    await Promise.all([first.exited, second.exited])
  }
}, 120_000)
