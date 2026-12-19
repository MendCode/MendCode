import { describe, expect, test } from "bun:test"
import { controllingTerminalPrefix, nativePtyDriver, ptyAvailable } from "../src/pty-native"

describe("pty controlling terminal", () => {
  test("the wrapper applies on macOS and common Linux CPUs, and is skipped without perl or elsewhere", () => {
    const perl = process.execPath
    expect(controllingTerminalPrefix({ platform: "darwin", arch: "arm64", perl }).slice(0, 2)).toEqual([perl, "-e"])
    expect(controllingTerminalPrefix({ platform: "linux", arch: "x64", perl }).slice(0, 2)).toEqual([perl, "-e"])
    expect(controllingTerminalPrefix({ platform: "darwin", perl: "/nonexistent/perl" })).toEqual([])
    expect(controllingTerminalPrefix({ platform: "darwin", perl: null })).toEqual([])
    expect(controllingTerminalPrefix({ platform: "win32", arch: "x64" })).toEqual([])
    expect(controllingTerminalPrefix({ platform: "linux", arch: "mips" })).toEqual([])
  })

  test.skipIf(!ptyAvailable() || controllingTerminalPrefix().length === 0)("a shell gets resizes and Ctrl+C interrupts it", async () => {
    let output = ""
    let exited: (code: number) => void = () => {}
    const done = new Promise<number>((resolve) => { exited = resolve })
    const waitFor = async (text: string) => {
      for (let i = 0; i < 200 && !output.includes(text); i++) await Bun.sleep(25)
      expect(output).toContain(text)
    }
    const proc = nativePtyDriver().spawn({
      command: "/bin/sh",
      args: ["-c", "trap 'echo SIZE:$(stty size)' WINCH; echo READY; while :; do sleep 1; done"],
      cwd: process.cwd(), env: { PATH: process.env.PATH }, cols: 80, rows: 24,
      data(text) { output += text }, exit: exited,
    })
    await waitFor("READY")
    proc.resize(132, 40)
    await waitFor("SIZE:40 132")
    proc.write("\x03")
    expect(await Promise.race([done, Bun.sleep(5000).then(() => "timeout")])).not.toBe("timeout")
  })

  test.skipIf(!ptyAvailable() || controllingTerminalPrefix().length === 0)("a command that cannot start ends the terminal with a failure", async () => {
    const code = await new Promise<number>((resolve) => {
      nativePtyDriver().spawn({ command: "/nonexistent/shell", args: [], cwd: process.cwd(), env: { PATH: process.env.PATH }, data() {}, exit: resolve })
    })
    expect(code).not.toBe(0)
  })
})

describe("pty availability", () => {
  test("needs a runtime terminal", () => {
    expect(ptyAvailable({ platform: "linux", env: {}, terminal: false })).toBe(false)
    expect(ptyAvailable({ platform: "darwin", env: {}, terminal: true })).toBe(true)
  })

  test("Windows ConPTY stays off unless MENDCODE_V2_CONPTY=1 and the runtime exposes a terminal", () => {
    expect(ptyAvailable({ platform: "win32", env: {}, terminal: true })).toBe(false)
    expect(ptyAvailable({ platform: "win32", env: { MENDCODE_V2_CONPTY: "0" }, terminal: true })).toBe(false)
    expect(ptyAvailable({ platform: "win32", env: { MENDCODE_V2_CONPTY: "1" }, terminal: false })).toBe(false)
    expect(ptyAvailable({ platform: "win32", env: { MENDCODE_V2_CONPTY: "1" }, terminal: true })).toBe(true)
  })
})
