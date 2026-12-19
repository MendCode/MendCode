import { COMPACTION_HELP } from "./help-text"
import type { Common, ParseResult } from "./automation"

/** `mendcode compaction`: how MendCode's own engine packs a full context (docs/compaction.md, "Compaction ahead"). */
export const COMPACTION_USAGE = COMPACTION_HELP
/** The settings `set` and `reset` take: the `compaction` fields, and `idle` for the `idle_compact` feature. */
export const COMPACTION_KEYS = ["ahead_start", "ahead_swap", "ahead_idle", "ahead_max_turns", "tail_turns", "idle"] as const
export type CompactionKey = (typeof COMPACTION_KEYS)[number]
export type CompactionAutomation = { kind: "compaction" } & (
  | { operation: "status" }
  | { operation: "mode"; mode: "ahead" | "classic" | "off" }
  | { operation: "set"; key: CompactionKey; value: number | boolean }
  | { operation: "reset"; key?: CompactionKey }
)

const BOOLEAN_KEYS = new Set<CompactionKey>(["ahead_idle", "idle"])

export function parseCompaction(argv: string[]): ParseResult | undefined {
  const words: string[] = []
  const flags = new Map<string, string | true>()
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (!token.startsWith("--")) { words.push(token); continue }
    const [name, inline] = token.slice(2).split(/=(.*)/s, 2)
    if (name === "dir" || name === "data-dir" || name === "format") flags.set(name, inline ?? argv[++i] ?? "")
    else flags.set(name!, true)
  }
  if (words[0] !== "compaction") return undefined
  const bad = (message: string): ParseResult => ({ ok: false, message, topic: "compaction" })
  if (flags.has("help")) return { ok: true, command: { kind: "help", topic: "compaction", json: false } }
  for (const name of flags.keys()) if (!["dir", "data-dir", "format", "json"].includes(name)) return bad(`unknown flag --${name}`)
  const format = flags.get("format")
  if (format !== undefined && format !== "text" && format !== "json") return bad("--format needs text|json")
  const dir = flags.get("data-dir") ?? flags.get("dir")
  const common: Common = { json: flags.has("json") || format === "json", ...(typeof dir === "string" && dir ? { dir } : {}) }
  const [, operation = "status", first, second] = words
  if (operation === "status" && words.length <= 2) return { ok: true, command: { ...common, kind: "compaction", operation: "status" } }
  if (operation === "mode" && words.length === 3 && (first === "ahead" || first === "classic" || first === "off")) return { ok: true, command: { ...common, kind: "compaction", operation: "mode", mode: first } }
  const key = COMPACTION_KEYS.find((candidate) => candidate === first)
  if (operation === "reset" && words.length <= 3 && (first === undefined || key)) return { ok: true, command: { ...common, kind: "compaction", operation: "reset", ...(key ? { key } : {}) } }
  if (operation === "set" && key && words.length === 4) {
    if (BOOLEAN_KEYS.has(key)) {
      if (!["on", "off", "true", "false"].includes(second!)) return bad(`${key} needs on|off`)
      return { ok: true, command: { ...common, kind: "compaction", operation: "set", key, value: second === "on" || second === "true" } }
    }
    const value = Number(second)
    if (!Number.isInteger(value)) return bad(`${key} needs a whole number`)
    return { ok: true, command: { ...common, kind: "compaction", operation: "set", key, value } }
  }
  return bad(COMPACTION_USAGE)
}
