import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { frameworkCompiler } from "../src/computer-windows"
import { driveProbe } from "./computer-real-drive"

// A real Windows desktop (CI: the windows-latest runner; see .github/workflows/computer-cross.yml). Opt-in, because it opens a window
// and sends real input: MENDCODE_COMPUTER_REAL=1. The helper is built by the system's own csc.exe exactly as for a user.
const real = process.platform === "win32" && process.env.MENDCODE_COMPUTER_REAL === "1"

const PROBE = `using System;
using System.Windows.Forms;
class Probe : Form {
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    Probe() {
        Text = "MendCode Probe"; Width = 420; Height = 300;
        var name = new TextBox { Left = 10, Top = 10, Width = 300, AccessibleName = "Name" };
        var secret = new TextBox { Left = 10, Top = 40, Width = 300, UseSystemPasswordChar = true, AccessibleName = "Secret" };
        var add = new Button { Left = 10, Top = 70, Width = 100, Text = "Add" };
        var result = new Label { Left = 10, Top = 110, Width = 300, Text = "Result: none" };
        var clicks = new Label { Left = 10, Top = 140, Width = 300, Height = 30, Text = "Clicks: 0" };
        int count = 0;
        add.Click += delegate { result.Text = "Result: " + name.Text; };
        clicks.MouseDown += delegate { count++; clicks.Text = "Clicks: " + count; };
        Controls.AddRange(new Control[] { name, secret, add, result, clicks });
        Shown += delegate { Activate(); SetForegroundWindow(Handle); };
    }
    [STAThread] static void Main() { Application.EnableVisualStyles(); Application.Run(new Probe()); }
}
`

const dir = mkdtempSync(path.join(tmpdir(), "mc-cu-windows-"))
// Windows keeps a program's file open for a moment after it ends.
afterAll(async () => {
  for (let left = 40; ; left--) {
    try { return rmSync(dir, { recursive: true, force: true }) } catch (error) { if (left === 0) throw error }
    await Bun.sleep(100)
  }
})

test.skipIf(!real)("a real WinForms app is listed, observed through UI Automation and driven by text, presses, pointer and keys", async () => {
  const csc = frameworkCompiler()
  expect(csc).toBeDefined()
  const source = path.join(dir, "probe.cs"), exe = path.join(dir, "mendcode-probe.exe")
  writeFileSync(source, PROBE)
  const built = Bun.spawnSync([csc!, "/nologo", "/target:winexe", `/out:${exe}`, "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll", source], { stdout: "pipe", stderr: "pipe" })
  expect(built.exitCode, built.stdout.toString()).toBe(0)
  const probe = Bun.spawn([exe], { stdout: "ignore", stderr: "ignore" })
  try {
    await Bun.sleep(2500)
    const report = await driveProbe({ dir, platform: "win32", bundleID: "mendcode-probe.exe" })
    console.log(JSON.stringify(report, null, 2))
    const code = report.code as Record<string, unknown>
    expect(report.apps).toContain("mendcode-probe.exe")
    expect(String(report.tree)).toContain("\"Add\"")
    expect(String(report.tree)).toContain("SecureTextField (secure)")
    expect(String(report.tree)).not.toContain("Secret")
    expect(code.result).toBe(true)
    expect(String(code.afterTyping)).toContain("!é")
    expect(String(code.secretKey)).toContain("secure or unknown field")
    expect(code.clicks).toBe(true)
    expect(String(code.afterKeys).length).toBe(String(code.afterTyping).length - 1)
    expect(report.capture).toMatchObject({ width: expect.any(Number), height: expect.any(Number), keyboardControlAvailable: true })
    expect(String(report.key)).toContain("\"sent\":true")
    expect(report.windowShot).toMatchObject({ region: "the observed window" })
  } finally {
    probe.kill()
    await probe.exited
  }
}, 180_000)
