// Disk and time of a new worktree: MendCode's light worktree (`addWorktree`, packages/daemon/src/light-worktree.ts) against a
// plain `git worktree add`, optionally followed by an install command so the plain worktree can run anything.
// Rounds alternate light and plain (order swapped every other round); disk is the drop in the volume's free bytes after `sync`,
// which counts only new blocks (a copy-on-write clone shares the source's), so other writes on the same volume add noise.
//   bun scripts/bench-worktrees.ts --repo PATH [--into DIR] [--rounds 5] [--install "pnpm install --frozen-lockfile --offline"] [--json]
// Use a copy of the project, not your working checkout: every worktree is removed again, but git records it. For a disk figure
// free of other writers, put the copy and --into on a volume of their own (macOS: a sparse APFS image from `hdiutil create
// -fs APFS -type SPARSE`, attached with `hdiutil attach`); the worktrees must be on the copy's volume to be cloned.
import { mkdtempSync, realpathSync, rmSync, statfsSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { addWorktree } from "../packages/daemon/src/light-worktree"

type Mode = "light" | "plain"
type Sample = { mode: Mode; light: boolean; seconds: number; diskMB: number; installSeconds?: number; installDiskMB?: number }

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]
}

function freeBytes(target: string): number {
  Bun.spawnSync(["sync"])
  const stats = statfsSync(target)
  return Number(stats.bavail) * Number(stats.bsize)
}

const MB = 1_000_000
const repo = option("--repo")
if (!repo) throw new TypeError("[BENCH]: --repo PATH is required")
const rounds = Number(option("--rounds") ?? 5)
const install = option("--install")
const root = realpathSync(mkdtempSync(path.join(option("--into") ?? tmpdir(), "mend-bench-worktrees-")))

async function one(mode: Mode, index: number): Promise<Sample> {
  if (mode === "plain") process.env.MENDCODE_LIGHT_WORKTREES = "0"
  else delete process.env.MENDCODE_LIGHT_WORKTREES
  const target = path.join(root, `${mode}-${index}`)
  const before = freeBytes(root)
  const started = performance.now()
  const result = await addWorktree({ repo: repo!, target, base: "HEAD" })
  const seconds = (performance.now() - started) / 1000
  if (!result.ok) throw new Error(`[BENCH]: ${mode} worktree failed: ${result.message}`)
  const sample: Sample = { mode, light: result.light, seconds: +seconds.toFixed(2), diskMB: +((before - freeBytes(root)) / MB).toFixed(1) }
  if (install && mode === "plain") {
    const installStarted = performance.now()
    const child = Bun.spawnSync(["sh", "-c", install], { cwd: target, stdout: "ignore", stderr: "ignore" })
    if (child.exitCode !== 0) throw new Error(`[BENCH]: install failed in ${target}`)
    sample.installSeconds = +((performance.now() - installStarted) / 1000).toFixed(2)
    sample.installDiskMB = +((before - freeBytes(root)) / MB).toFixed(1)
  }
  Bun.spawnSync(["git", "-C", repo!, "worktree", "remove", "--force", target])
  rmSync(target, { recursive: true, force: true })
  Bun.spawnSync(["git", "-C", repo!, "worktree", "prune"])
  return sample
}

const median = (values: number[]) => { const sorted = values.toSorted((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)]! }
const samples: Sample[] = []
try {
  for (let round = 0; round < rounds; round++) {
    const order: Mode[] = round % 2 === 0 ? ["light", "plain"] : ["plain", "light"]
    for (const mode of order) samples.push(await one(mode, round))
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}

if (process.argv.includes("--json")) console.log(JSON.stringify(samples))
for (const mode of ["light", "plain"] as const) {
  const own = samples.filter((sample) => sample.mode === mode)
  const range = (pick: (sample: Sample) => number | undefined) => {
    const values = own.map(pick).filter((value): value is number => value !== undefined)
    return values.length ? `${median(values)} [${Math.min(...values)}-${Math.max(...values)}]` : "-"
  }
  console.log(`${mode.padEnd(5)} light=${own.every((sample) => sample.light)} time ${range((s) => s.seconds)} s  disk ${range((s) => s.diskMB)} MB` +
    (mode === "plain" && install ? `  + install ${range((s) => s.installSeconds)} s, disk then ${range((s) => s.installDiskMB)} MB` : ""))
}
