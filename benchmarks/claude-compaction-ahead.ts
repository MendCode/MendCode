/**
 * How long a Claude Code turn stops for an automatic compaction, before and after compaction ahead, on recorded session shapes.
 *
 * `fixtures/claude-compaction-shapes.json` holds, for 776 automatic compactions of MendCode-driven Claude Code sessions (`claude -p`,
 * which writes every summary at the point), numbers only: the point, how long Claude Code's summary took, and how many seconds before
 * it the context first reached 50, 55, ..., 95 % of the point. Each one is replayed through the real hooks module
 * (`packages/engine-claude/assets/compaction-ahead/register.mjs`) on a virtual clock: a request at each recorded crossing, a fork that
 * takes as long as that compaction's own summary did, and the compaction at the recorded moment. Before: the turn waits the whole
 * summary. After: nothing when the fork is ready, the rest of it when it is still being written, the whole summary when the hooks
 * leave the compaction to Claude Code.
 *
 * usage: bun benchmarks/claude-compaction-ahead.ts [--start 80]
 */
import shapes from "./fixtures/claude-compaction-shapes.json"
import { DEFAULT_CLAUDE_AHEAD_START_PERCENT } from "../packages/protocol/src/compaction-ahead-data"
import { aheadHarness, disposeAheadHarnesses } from "../packages/engine-claude/test/ahead-harness"

export type ReplayResult = { startPercent: number; before: number[]; after: number[]; answered: number }

type Row = Array<number | null>

/** The recorded requests of one compaction: the latest crossing time of each band, highest band first at a shared time. */
function steps(row: Row): Array<{ time: number; tokens: number }> {
  const point = row[0]!
  const byTime = new Map<number, number>()
  shapes.percents.forEach((percent, index) => {
    const before = row[index + 2]
    if (before === null || before === undefined) return
    byTime.set(-before, Math.max(byTime.get(-before) ?? 0, Math.ceil(point * percent / 100)))
  })
  return [...byTime].sort(([a], [b]) => a - b).map(([time, tokens]) => ({ time, tokens }))
}

async function replayOne(row: Row, startPercent: number): Promise<{ before: number; after: number; answered: boolean }> {
  const point = row[0]!
  const summary = row[1]! / 1000
  const h = await aheadHarness({ at: Math.floor(point * startPercent / 100), point })
  const readyAt: number[] = []
  const settled = new Set<number>()
  const settle = async (now: number) => {
    for (const [index, fork] of h.forks.entries()) {
      if (settled.has(index) || readyAt[index]! > now) continue
      settled.add(index)
      fork.reply.resolve({ isAnswered: true, text: "## Goal\n- replayed" })
    }
    await Bun.sleep(0)
  }
  for (const step of steps(row)) {
    await settle(step.time)
    const forks = h.forks.length
    await h.step(step.tokens)
    if (h.forks.length > forks) readyAt[forks] = step.time + summary
  }
  await settle(0)
  const compaction = h.compact()
  await Bun.sleep(0)
  // A fork still being written is awaited by the hooks: the turn waits until it is ready.
  const pending = h.forks.findIndex((_, index) => !settled.has(index))
  const waited = pending >= 0 ? readyAt[pending]! : 0
  await settle(Number.POSITIVE_INFINITY)
  await compaction
  const answered = h.core() === 0
  return { before: summary, after: answered ? Math.max(0, waited) : summary, answered }
}

export async function replayShapes(input: { startPercent?: number } = {}): Promise<ReplayResult> {
  const startPercent = input.startPercent ?? DEFAULT_CLAUDE_AHEAD_START_PERCENT
  const result: ReplayResult = { startPercent, before: [], after: [], answered: 0 }
  try {
    for (const row of shapes.rows as Row[]) {
      const one = await replayOne(row, startPercent)
      result.before.push(one.before)
      result.after.push(one.after)
      if (one.answered) result.answered++
    }
  } finally {
    disposeAheadHarnesses()
  }
  return result
}

export const quantile = (values: readonly number[], q: number) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0
}

function line(label: string, waits: readonly number[]) {
  const under = waits.filter((wait) => wait < 3).length
  return `${label.padEnd(22)} p50 ${quantile(waits, 0.5).toFixed(1).padStart(5)} s   p75 ${quantile(waits, 0.75).toFixed(1).padStart(5)} s   p90 ${quantile(waits, 0.9).toFixed(1).padStart(5)} s   under 3 s ${String(Math.round(100 * under / waits.length)).padStart(3)} %`
}

if (import.meta.main) {
  const flag = process.argv.indexOf("--start")
  const starts = flag > 0 ? [Number(process.argv[flag + 1])] : [DEFAULT_CLAUDE_AHEAD_START_PERCENT, 90]
  console.log(`${shapes.rows.length} recorded automatic compactions (${shapes.source})`)
  let printedBefore = false
  for (const startPercent of starts) {
    const result = await replayShapes({ startPercent })
    if (!printedBefore) console.log(line("before (Claude Code)", result.before))
    printedBefore = true
    console.log(`${line(`after, start ${startPercent} %`, result.after)}   summary ready or awaited ${result.answered}/${result.after.length}`)
  }
}
