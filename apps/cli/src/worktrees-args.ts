import { WORKTREES_HELP } from "./help-text"
import type { Common, ParseResult } from "./automation"

export const WORKTREES_USAGE = WORKTREES_HELP
export type WorktreesAutomation = { kind: "worktrees"; action: "list" | "size" | "gc" | "add"; yes: boolean; artifacts: boolean; idleDays?: number; path?: string; branch?: string; base?: string; repo?: string }
const booleans = new Set(["json", "help", "yes", "artifacts", "dry-run"])
const values = new Set(["idle", "dir", "data-dir", "branch", "base", "repo"])

export function parseWorktrees(argv: string[]): ParseResult | undefined {
  let topic: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (token === "--dir" || token === "--data-dir") { i++; continue }
    if (token.startsWith("--")) continue
    topic = token
    break
  }
  if (topic !== "worktrees") return undefined
  const words: string[] = [], flags = new Map<string, string | boolean>()
  const bad = (message: string): ParseResult => ({ ok: false, message, topic: "worktrees" })
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (!token.startsWith("--")) { words.push(token); continue }
    const [name, inline] = token.slice(2).split(/=(.*)/s, 2)
    if (booleans.has(name!)) {
      if (inline !== undefined && !["true", "false"].includes(inline)) return bad(`--${name} needs true|false`)
      if (inline !== "false") flags.set(name!, true)
    } else if (values.has(name!)) {
      const value = inline ?? argv[++i]
      if (!value || value.startsWith("--")) return bad(`--${name} needs a value`)
      flags.set(name!, value)
    } else if (words[0] === "worktrees") return bad(`unknown flag ${token}`)
  }
  if (words[0] !== "worktrees") return undefined
  if (flags.has("help")) return { ok: true, command: { kind: "help", topic: "worktrees", json: false } }
  const action = words[1] ?? "list"
  const text = (name: string) => typeof flags.get(name) === "string" ? String(flags.get(name)) : undefined
  if (action === "add") {
    if (words.length !== 3) return bad("usage: worktrees add <path> [--branch NAME] [--base REF] [--repo DIR]")
    if (["idle", "yes", "artifacts", "dry-run"].some((name) => flags.has(name))) return bad("add takes --branch, --base and --repo")
    return { ok: true, command: { json: flags.has("json"), kind: "worktrees", action: "add", yes: false, artifacts: false, path: words[2]!, ...(text("branch") ? { branch: text("branch")! } : {}), ...(text("base") ? { base: text("base")! } : {}), ...(text("repo") ? { repo: text("repo")! } : {}) } }
  }
  if (!["list", "size", "gc"].includes(action) || words.length > 2) return bad(WORKTREES_USAGE)
  if (["branch", "base", "repo"].some((name) => flags.has(name))) return bad("--branch, --base and --repo belong to add")
  const idle = flags.get("idle")
  const parsed = typeof idle === "string" ? /^(\d+)d?$/.exec(idle)?.[1] : undefined
  if (idle !== undefined && parsed === undefined) return bad("--idle needs a number of days like 14d")
  if (action !== "gc" && (flags.has("yes") || flags.has("artifacts"))) return bad(`--yes and --artifacts belong to gc`)
  if (flags.has("yes") && flags.has("dry-run")) return bad("--yes and --dry-run exclude each other")
  const dir = text("data-dir") ?? text("dir")
  const common: Common = { json: flags.has("json"), ...(dir ? { dir } : {}) }
  return { ok: true, command: { ...common, kind: "worktrees", action: action as WorktreesAutomation["action"], yes: flags.has("yes"), artifacts: flags.has("artifacts"), ...(parsed === undefined ? {} : { idleDays: Number(parsed) }) } }
}
