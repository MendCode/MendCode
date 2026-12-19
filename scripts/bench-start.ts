// Wall time of a CLI's `--help` (or any argument list): the given binaries alternate, each launch in a throwaway HOME, and
// the median and range per binary are printed. Warm runs: one untimed launch of each binary first, so the system's check of a
// freshly copied file is not counted.
//   bun scripts/bench-start.ts [--runs 40] [--args "--help"] BINARY [BINARY ...]
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]
}

const runs = Number(option("--runs") ?? 40)
const args = (option("--args") ?? "--help").split(" ").filter(Boolean)
const binaries = process.argv.slice(2).filter((value, index, all) => !value.startsWith("--") && !all[index - 1]?.startsWith("--"))
if (!binaries.length) throw new TypeError("[BENCH]: name at least one binary")

const home = mkdtempSync(path.join(tmpdir(), "mend-bench-start-"))
const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, TERM: "dumb" }
function launch(binary: string): number {
  const began = performance.now()
  const child = Bun.spawnSync([binary, ...args], { env, stdin: "ignore", stdout: "ignore", stderr: "ignore" })
  const elapsed = performance.now() - began
  if (child.exitCode !== 0) throw new Error(`[BENCH]: ${binary} ${args.join(" ")} exited ${child.exitCode}`)
  return elapsed
}

const times = new Map<string, number[]>(binaries.map((binary) => [binary, []]))
try {
  for (const binary of binaries) launch(binary)
  for (let round = 0; round < runs; round++) {
    const order = round % 2 === 0 ? binaries : binaries.toReversed()
    for (const binary of order) times.get(binary)!.push(launch(binary))
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}

for (const [binary, values] of times) {
  const sorted = values.toSorted((a, b) => a - b)
  const median = sorted[Math.floor(sorted.length / 2)]!
  console.log(`${binary} ${args.join(" ")}: median ${median.toFixed(1)} ms [${sorted[0]!.toFixed(1)}-${sorted.at(-1)!.toFixed(1)}] over ${values.length} runs`)
}
