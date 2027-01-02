import type { LiveContext } from "@mendcode/kernel"
import { estimateTokens, IMAGE_TOKENS, usageContext } from "@mendcode/protocol/wire"
import type { ContextMessage, ContextReport, ContextSection, SessionEvent } from "@mendcode/protocol"

type Usage = Extract<SessionEvent, { type: "usage.recorded" }>
type Role = ContextMessage["role"]

const PREVIEW = 160
const LARGEST = 5
const FILES = 100
/** The file a card names: `read: src/app.ts`. */
const FILE_CARD = /^(read|write|edit|notebook_edit): (.+)$/

/** What the conversation holds by MendCode's transcript: the messages since the last compaction, with that compaction's summary. */
export type HarnessHistory = {
  byRole: Record<Role, { chars: number; count: number }>
  images: number
  largest: ContextMessage[]
  files: NonNullable<ContextReport["files"]>
  /** The last finished compaction: where it ended and what the harness said was left after it. */
  compaction?: { seq: number; tokens?: number }
}

/**
 * Folds a session's events into sizes, page by page, keeping no text beyond the five largest previews. A finished compaction starts
 * the count again with its summary. A sub-agent's messages are in its own context, and an undone turn's are in none.
 */
export function createHarnessHistory(undone: ReadonlySet<string>) {
  type Open = { kind: string; title: string; input: number; output: number; preview: string }
  const open = new Map<string, Open>()
  let files = new Map<string, HarnessHistory["files"][number]>()
  const empty = (): HarnessHistory => ({ byRole: { user: { chars: 0, count: 0 }, assistant: { chars: 0, count: 0 }, tool: { chars: 0, count: 0 } }, images: 0, largest: [], files: [] })
  let held = empty()
  const add = (role: Role, chars: number, preview: string) => {
    if (!chars) return
    held.byRole[role].chars += chars
    held.byRole[role].count++
    const last = held.largest[LARGEST - 1]
    if (last && last.chars >= chars) return
    held.largest = [...held.largest, { role, chars, tokens: estimateTokens(chars), preview: preview.slice(0, PREVIEW * 4).replace(/\s+/g, " ").trim().slice(0, PREVIEW) }].sort((a, b) => b.chars - a.chars).slice(0, LARGEST)
  }
  const roleOf = (kind: string): Role | undefined => (kind === "user_message" ? "user" : kind === "agent_message" ? "assistant" : kind === "tool_call" ? "tool" : undefined)
  const close = (item: Open) => {
    const role = roleOf(item.kind)
    if (role) add(role, item.input + item.output, role === "tool" ? item.title || item.preview : item.preview)
    const [, verb, path] = role === "tool" ? FILE_CARD.exec(item.title) ?? [] : []
    if (!verb || !path) return
    const file = files.get(path) ?? { path: path.slice(0, 4096), reads: 0, edits: 0, tokens: 0 }
    if (verb === "read") file.reads++
    else file.edits++
    file.tokens += estimateTokens(item.input + item.output)
    files.set(path, file)
  }
  return {
    add(events: Iterable<SessionEvent>) {
      for (const event of events) {
        if (event.type === "item.started") {
          if (undone.has(event.turnId) || typeof event.meta?.agentParent === "string" || !roleOf(event.kind) && event.kind !== "compaction") continue
          const title = typeof event.meta?.tool === "string" ? event.meta.tool : ""
          open.set(event.itemId, { kind: event.kind, title, input: event.kind === "tool_call" ? title.length + (typeof event.meta?.input === "string" ? event.meta.input.length : 0) : 0, output: 0, preview: "" })
        } else if (event.type === "item.delta") {
          const item = open.get(event.itemId)
          if (!item) continue
          item.output += event.text.length
          if (item.preview.length < PREVIEW) item.preview += event.text.slice(0, PREVIEW)
        } else if (event.type === "item.completed") {
          const item = open.get(event.itemId)
          if (!item) continue
          open.delete(event.itemId)
          if (event.text !== undefined) { item.output = event.text.length; item.preview = event.text.slice(0, PREVIEW * 4) }
          if (event.blob) item.output = event.blob.bytes
          if (item.kind === "tool_call" && event.toolInput) item.input = item.title.length + event.toolInput.length
          if (item.kind === "compaction") {
            if (event.status !== "ok") continue
            const tokens = event.meta?.postTokens
            files = new Map()
            held = { ...empty(), compaction: { seq: event.seq, ...(typeof tokens === "number" ? { tokens } : {}) } }
            add("user", item.output, item.preview)
            continue
          }
          close(item)
          if (item.kind === "user_message") held.images += event.attachments?.filter((ref) => ref.mime.startsWith("image/")).length ?? 0
        }
      }
    },
    /** Items still running count with what they hold so far. */
    result(): HarnessHistory {
      for (const item of open.values()) close(item)
      open.clear()
      held.files = [...files.values()].sort((a, b) => b.tokens - a.tokens).slice(0, FILES)
      return held
    },
  }
}

/**
 * `/context` for a session Claude Code or Codex runs: they keep the request themselves. While Claude Code's process runs, its own report
 * says what the parts are (`live`), and the last call's count stays the measured total. Otherwise that count is the total, MendCode's
 * transcript since the last compaction (chars / 4) says how much of it is messages, and the rest is the harness's prompt, tools and files.
 * The parts always add up to `estimatedTokens`.
 */
export function harnessContextReport(input: { harness: string; model: string; history: HarnessHistory; live?: LiveContext | undefined; lastUsage?: Usage | undefined; contextWindow?: number | undefined; compactAtTokens: number }): ContextReport {
  const { history, live } = input
  const section = (id: string, label: string, tokens: number, count?: number, chars = tokens * 4): ContextSection => ({ id, label, chars, tokens, ...(count === undefined ? {} : { count }) })
  const roles = [
    { id: "history:user", label: "history · user", ...history.byRole.user },
    { id: "history:assistant", label: "history · assistant", ...history.byRole.assistant },
    { id: "history:tool", label: "history · tool results", ...history.byRole.tool },
    ...(history.images ? [{ id: "history:images", label: "history · images", chars: history.images * IMAGE_TOKENS * 4, count: history.images }] : []),
  ]
  const written = roles.reduce((sum, entry) => sum + estimateTokens(entry.chars), 0)
  // A count from before the last compaction says nothing of what is held now.
  const stale = history.compaction !== undefined && (input.lastUsage?.seq ?? 0) < history.compaction.seq
  const counted = input.lastUsage && !stale ? usageContext(input.lastUsage) : undefined
  const used = live?.usedTokens ?? counted ?? (stale ? history.compaction?.tokens : undefined) ?? written
  const messages = live?.categories.find((entry) => entry.id === "messages")?.tokens ?? (live ? 0 : Math.min(written, used))
  // One message or file is never larger than what all of them take.
  const scale = written > messages ? messages / written : 1
  const sized = <T extends { tokens: number }>(entry: T): T => (scale === 1 ? entry : { ...entry, tokens: Math.round(entry.tokens * scale) })
  const count = roles.slice(0, 3).reduce((sum, entry) => sum + entry.count, 0)
  const rest = used - messages
  const categories = live
    ? live.categories.map((entry) => (entry.id === "messages" ? { ...entry, count } : entry))
    : [...(rest > 0 ? [section("harness", `${input.harness} prompt, tools and files`, rest)] : []), section("messages", "messages", messages, count)]
  // The transcript's own parts, scaled to what the messages take, so the sections add up as well.
  let left = messages
  const parts = roles.map((entry, index) => {
    const tokens = index === roles.length - 1 ? left : Math.min(left, written ? Math.round((estimateTokens(entry.chars) * messages) / written) : 0)
    left -= tokens
    return section(entry.id, entry.label, tokens, entry.count, entry.chars)
  })
  const sections = [...(rest > 0 ? [section("system:harness", `system · ${input.harness}'s own prompt, tools and files`, rest)] : []), ...parts]
  return {
    model: input.model,
    harness: input.harness,
    ...(input.contextWindow ? { contextWindow: input.contextWindow } : {}),
    categories,
    ...(live ? { mcpTools: live.mcpTools, agents: live.agents, skills: live.skills, memoryFiles: live.memoryFiles } : {}),
    sections,
    largest: history.largest.map(sized),
    ...(history.files.length ? { files: history.files.map(sized) } : {}),
    images: history.images,
    estimatedTokens: used,
    ...(counted !== undefined ? { measuredTokens: counted } : {}),
    compactAtTokens: live?.compactAtTokens ?? input.compactAtTokens,
  }
}
