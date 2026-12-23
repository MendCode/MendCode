import type { Line } from "../../ui/theme"
import { muted, span, type CommandReader } from "./types"

/**
 * What did not pass: each failing test with its error and where it is, or the errors of a type check under their file. The count is in
 * the header already (`shellSummary`). A run where everything passed is left to that summary.
 */
const RUNNER = /(?:^|[\s;&|(])(?:(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?test|bun\s+test|vitest|jest|pytest|cargo\s+test|go\s+test|node\s+--test)\b/
const COMPILER = /(?:^|[\s;&|(])(?:tsc|tsgo|(?:bunx?|npx|pnpm(?:\s+exec)?|npm\s+run|bun\s+run|pnpm\s+run|yarn)\s+(?:tsc|typecheck|type-check))\b/

/** The line of each runner that names a failing test. */
const FAILED: readonly RegExp[] = [
  /^\(fail\) (.+?)(?: \[[\d.]+m?s\])?$/, // bun
  /^\s*FAIL\s+(\S.* > .+?)(?: \d+m?s)?$/, // vitest
  /^\s+● (.+ › .+)$/, // jest
  /^FAILED (\S+::\S+)(?: - .*)?$/, // pytest
  /^test (\S+) \.\.\. FAILED$/, // cargo
  /^\s*--- FAIL: (\S+)/, // go
  /^not ok \d+ - (.+)$/, // node, tap
]
const REASON = /^\s*(?:error|[A-Z]\w*Error|AssertionError|panicked)\b:? ?(.*)$/
const VALUES = /^\s*[-+]?\s*(Expected|Received)\b:?\s*(.+)$/
const PLACE = /(?:\(|❯ |at )((?:[A-Za-z]:)?[^\s():]+\.\w+:\d+)(?::\d+)?\)?/

const DIAGNOSTIC = /^(.+?)(?:\((\d+),(\d+)\)|:(\d+):(\d+)) ?[-:] error (TS\d+): (.+)$/

type Failure = { name: string; reason?: string; values: string[]; place?: string }

function tests(lines: readonly string[]): Line[] {
  const found = new Map<string, Failure>()
  // Bun prints a test's error above its `(fail)` line; the others print it below.
  const above = lines.some((line) => line.startsWith("(fail) "))
  let current: Failure = { name: "", values: [] }
  for (const line of lines) {
    const name = FAILED.map((pattern) => pattern.exec(line)?.[1]).find(Boolean)
    if (name) {
      const known = found.get(name)
      if (above) { if (!known) found.set(name, { ...current, name }); current = { name: "", values: [] } }
      else { current = known ?? { name, values: [] }; found.set(name, current) }
      continue
    }
    if (above && /^\(pass\) /.test(line)) { current = { name: "", values: [] }; continue }
    if (!above && !current.name) continue
    const reason = REASON.exec(line)
    const value = VALUES.exec(line)
    const place = PLACE.exec(line)
    if (reason && current.reason === undefined) current.reason = line.trim()
    else if (value && current.values.length < 2) current.values.push(`${value[1]!.toLowerCase()} ${value[2]!.trim()}`)
    else if (place && !current.place && !place[1]!.includes("node_modules")) current.place = place[1]!
  }
  return [...found.values()].flatMap((failure): Line[] => [
    [span("✗ ", "error", { bold: true }), span(failure.name)],
    ...(failure.values.length || failure.reason ? [[muted(`  ${failure.values.join(", ") || failure.reason}`)]] : []),
    ...(failure.place ? [[muted(`  ${failure.place}`)]] : []),
  ])
}

function diagnostics(lines: readonly string[]): Line[] {
  const files = new Map<string, Line[]>()
  for (const line of lines) {
    const hit = DIAGNOSTIC.exec(line)
    if (!hit) continue
    const rows = files.get(hit[1]!) ?? []
    files.set(hit[1]!, rows)
    rows.push([muted(`  ${hit[2] ?? hit[4]}:${hit[3] ?? hit[5]}  `), span(hit[7]!), muted(`  ${hit[6]}`)])
  }
  return [...files].flatMap(([file, rows]) => [[span(file, "error")], ...rows])
}

export const failuresReader: CommandReader = {
  id: "failures",
  failures: true,
  read(command, lines) {
    const rows = [...(COMPILER.test(command) ? diagnostics(lines) : []), ...(RUNNER.test(command) ? tests(lines) : [])]
    return rows.length ? { facts: [], rows } : undefined
  },
}
