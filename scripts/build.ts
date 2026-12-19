import path from "node:path"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { computeBuildId } from "../packages/build-id/src"
import { removeBunBuildLeftovers } from "./bun-build-leftovers"
import { checkBun } from "./bun-version"
import { captureHelpTable, HELP_TABLE_ENV } from "./help-table"

checkBun("building")

export const TARGETS = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "windows-x64"] as const

const root = path.join(import.meta.dir, "..")
const args = process.argv.slice(2)
const value = (name: string) => {
  const index = args.indexOf(`--${name}`)
  return index < 0 ? undefined : args[index + 1]
}
const target = value("target")?.replace(/^bun-/, "")
if (target && !(TARGETS as readonly string[]).includes(target)) throw new Error(`unsupported target: ${target}`)
for (let i = 0; i < args.length; i += 2) {
  if (!["--target", "--outfile", "--exec-argv"].includes(args[i]!) || !args[i + 1] || (args[i]! !== "--exec-argv" && args[i + 1]!.startsWith("--"))) throw new Error("usage: bun run build [--target darwin-arm64|darwin-x64|linux-x64|linux-arm64|windows-x64] [--outfile PATH] [--exec-argv RUNTIME_FLAGS]")
}
/** Runtime flags baked into the binary (`bun build --compile-exec-argv`), for memory experiments such as `--smol` (docs/performance.md). Nothing by default. */
const execArgv = value("exec-argv")
const windows = target ? target === "windows-x64" : process.platform === "win32"
const outfile = path.resolve(value("outfile") ?? path.join(root, "dist", `mendcode${windows ? ".exe" : ""}`))
mkdirSync(path.dirname(outfile), { recursive: true })
// Help and version answers are captured from the program on the platform it is built for, so the binary prints them without loading
// it (apps/cli/src/fast-help.ts). A cross-build has none: its help runs the full program.
const host = `${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`
const helpDir = !target || target === host ? mkdtempSync(path.join(tmpdir(), "mendcode-help-table-")) : undefined
let code = 1
// The temporary help table goes whether capturing it, spawning the build or the build itself fails.
try {
if (helpDir) writeFileSync(path.join(helpDir, "help.json"), JSON.stringify(await captureHelpTable({ root })))
const child = Bun.spawn([
  // --splitting: the daemon, the pages and every other lazily imported module stay separate chunks inside the executable and are read and parsed
  // only when something imports them. One bundle made every process carry the whole program: a terminal that only attaches to a daemon was 22 MB
  // larger and the daemon 10 MB (docs/performance.md).
  process.execPath, "build", "--compile", "--splitting", "--minify", "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig",
  "--define", `MENDCODE_COMPILED_BUILD_ID=${JSON.stringify(computeBuildId(process.env, "release"))}`,
  // The system the binary runs on: it carries only that system's computer-use helper (packages/daemon/src/computer-helpers.ts).
  "--define", `MENDCODE_TARGET_OS=${JSON.stringify(target ? (target.startsWith("windows") ? "win32" : target.split("-")[0]) : process.platform)}`,
  ...(execArgv ? [`--compile-exec-argv=${execArgv}`] : []),
  ...(target ? [`--target=bun-${target}`] : []),
  path.join(root, "apps/cli/src/entry.ts"), "--outfile", outfile,
], { cwd: path.dirname(outfile), stdout: "inherit", stderr: "inherit", env: { ...process.env, ...(helpDir ? { [HELP_TABLE_ENV]: path.join(helpDir, "help.json") } : {}) } })
code = await child.exited
} finally {
  if (helpDir) rmSync(helpDir, { recursive: true, force: true })
}
// bun leaves one executable-sized temp file per compile next to the output; whether the build worked or not, old ones go.
removeBunBuildLeftovers(path.dirname(outfile))
if (code !== 0) process.exit(code)
// Bun 1.3 can leave a stale ad-hoc Mach-O signature after appending the bundle.
if (process.platform === "darwin" && (!target || target.startsWith("darwin-"))) {
  const signing = Bun.spawn(["/usr/bin/codesign", "--force", "--sign", "-", outfile], { stdout: "inherit", stderr: "inherit" })
  process.exit(await signing.exited)
}
