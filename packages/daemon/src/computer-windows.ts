import { createHash, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { runManaged } from "@mendcode/tools"
import sourceFile from "../assets/computer-windows.cs" with { type: "file" }
import { NotDelivered } from "./computer-accessibility"

const PREFIX = "mendcode-computer-"
const REFERENCES = ["System.dll", "System.Core.dll", "System.Drawing.dll", "System.Windows.Forms.dll", "System.Web.Extensions.dll"]
const WPF = ["UIAutomationClient.dll", "UIAutomationTypes.dll", "WindowsBase.dll"]

/** The C# compiler of the .NET Framework 4, part of every Windows 10 and 11. */
export function frameworkCompiler(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const windows = env.WINDIR ?? env.SystemRoot ?? "C:\\Windows"
  for (const framework of ["Framework64", "Framework"]) {
    const csc = path.win32.join(windows, "Microsoft.NET", framework, "v4.0.30319", "csc.exe")
    if (existsSync(csc)) return csc
  }
  return undefined
}

/** The csc arguments that build the helper: a console program that references UI Automation, WinForms (the indicator) and GDI+. */
export function compileArguments(csc: string, source: string, output: string): string[] {
  const wpf = path.win32.join(path.win32.dirname(csc), "WPF")
  return [csc, "/nologo", "/optimize+", "/target:exe", "/platform:anycpu", `/out:${output}`, ...REFERENCES.map((name) => `/r:${name}`), ...WPF.map((name) => `/r:${path.win32.join(wpf, name)}`), source]
}

/**
 * Builds the helper on first use with the system's own C# compiler, once per version of its source, into the data folder; nothing is
 * downloaded. Older builds are removed.
 */
export async function ensureWindowsHelper(dir: string, signal: AbortSignal): Promise<string> {
  const source = await Bun.file(sourceFile).text()
  const folder = path.join(dir, "computer-native")
  const name = `${PREFIX}${createHash("sha256").update(source).update(process.arch).digest("hex").slice(0, 16)}.exe`
  const executable = path.join(folder, name)
  if (existsSync(executable)) return executable
  const csc = frameworkCompiler()
  if (!csc) throw new NotDelivered("Computer use on Windows builds a small helper with the .NET Framework 4 C# compiler (csc.exe), which was not found. Turn on .NET Framework 4.8 in Windows Features, then try again. No input was sent.")
  const work = path.join(folder, `build-${randomUUID()}`)
  await mkdir(work, { recursive: true })
  try {
    const file = path.join(work, "computer.cs"), built = path.join(work, name)
    await writeFile(file, source)
    const compiled = await runManaged({ argv: compileArguments(csc, file, built), cwd: work, env: process.env, timeoutMs: 120_000, signal })
    if (compiled.cancelled) throw new NotDelivered("Building the computer helper was cancelled; no input was sent")
    if (compiled.timedOut) throw new NotDelivered("Building the computer helper took over 120 seconds; no input was sent")
    if (compiled.exitCode !== 0 || !existsSync(built)) throw new NotDelivered("Building the computer helper failed: " + compiled.output.slice(0, 1000))
    await rename(built, executable)
  } finally { await rm(work, { recursive: true, force: true }) }
  for (const old of await readdir(folder).catch(() => [])) if (old.startsWith(PREFIX) && old.endsWith(".exe") && old !== name) await rm(path.join(folder, old), { force: true }).catch(() => {})
  return executable
}
