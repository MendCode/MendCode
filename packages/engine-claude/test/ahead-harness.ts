import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

/**
 * The compaction-ahead hooks module (`assets/compaction-ahead/register.mjs`) as Claude Code runs it, with a fake `$` around it: a
 * transcript that grows one request at a time, forks whose replies the caller settles, and Claude Code's own compaction counted
 * when the hooks pass it on. A fresh module per call, since its state is the module's own. Used by the tests and the replay benchmark.
 */

export type AheadMessage = {
  role: "user" | "assistant"
  text: string
  toolUses: Array<{ tool_use_id: string; tool: string; input: Record<string, unknown> }>
  toolResults?: Array<{ tool_use_id: string; text: string; isError: boolean }>
  handle?: string
}
export type ForkReply = { isAnswered: boolean; text?: string; reason?: string }
type Deferred<T> = { promise: Promise<T>; resolve(value: T): void }
const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

const MODULE = path.join(import.meta.dir, "../assets/compaction-ahead/register.mjs")
let folder: string | undefined
let loaded = 0

type Hook = (...args: any[]) => any

/** Removes the copies of the module the harnesses loaded. */
export function disposeAheadHarnesses() {
  if (folder) rmSync(folder, { recursive: true, force: true })
  folder = undefined
}

/**
 * `refuseNewest`: how many of the newest user rows Claude Code does not hold yet in the last request it sent (a `from.upTo` naming
 * one is refused, as Claude Code refuses a row its snapshot lacks).
 */
export async function aheadHarness(input: { at?: number; point?: number; maxTurns?: number; prompt?: string; language?: string; refuseNewest?: number; /** The session's files, shared by the processes that run it one after another. */ files?: Record<string, string>; /** A transcript an earlier process of the session left. */ transcript?: AheadMessage[] } = {}) {
  folder ??= mkdtempSync(path.join(tmpdir(), "mendcode-claude-ahead-module-"))
  const file = path.join(folder, `register-${++loaded}.mjs`)
  await Bun.write(file, await Bun.file(MODULE).text())
  const hooks = new Map<string, Hook>()
  ;(await import(file)).register((name: string, handler: Hook) => void hooks.set(name, handler))
  const transcript: AheadMessage[] = input.transcript ?? []
  const forks: Array<{ prompt: string; upTo: string | undefined; reply: Deferred<ForkReply> }> = []
  const refused: string[] = []
  const files: Record<string, string> = Object.assign(input.files ?? {}, { "/ahead/prompt.md": input.prompt ?? "## Goal\nSummarize.", ...(input.language ? { "/ahead/language.txt": input.language } : {}) })
  const env: Record<string, string> = {
    MENDCODE_AHEAD_AT: String(input.at ?? 800),
    MENDCODE_AHEAD_POINT: String(input.point ?? 1000),
    MENDCODE_AHEAD_MAX_TURNS: String(input.maxTurns ?? 20),
    MENDCODE_AHEAD_PROMPT_FILE: "/ahead/prompt.md",
    MENDCODE_AHEAD_READY_FILE: "/ahead/ready.json",
    ...(input.language ? { MENDCODE_AHEAD_LANGUAGE_FILE: "/ahead/language.txt" } : {}),
  }
  const slept = deferred<void>()
  const $ = {
    env: { get: async (name: string) => env[name] },
    fs: { read: async (name: string) => { if (!(name in files)) throw new Error("ENOENT"); return files[name] }, write: async (name: string, text: string) => { files[name] = text } },
    clock: { sleep: () => slept.promise },
    // Rows carry their id only on a read that names `last`, as Claude Code's do.
    session: { messages: async (args?: { last?: number }) => transcript.slice(args?.last ? -args.last : 0).map((message, index, rows) => ({ ...message, ...(args?.last ? { uuid: `row-${transcript.length - rows.length + index}` } : {}) })) },
    model: {
      complete: (request: { prompt: string; from?: { upTo?: string } }) => {
        const upTo = request.from?.upTo
        const users = transcript.map((message, index) => (message.role === "user" ? `row-${index}` : undefined)).filter(Boolean)
        const newest = input.refuseNewest ?? 0
        if (upTo && (Number(upTo.slice(4)) >= held || (newest > 0 && users.slice(-newest).includes(upTo)))) {
          refused.push(upTo)
          return Promise.reject(new Error("model.complete: nothing to read: no such row in its last request, or none to keep (host check)"))
        }
        const reply = deferred<ForkReply>()
        forks.push({ prompt: request.prompt, upTo, reply })
        return reply.promise
      },
    },
  }
  let turn = 0
  let core = 0
  /** Rows the last request sent; Claude Code refuses a `from.upTo` past them. */
  let held = 0
  /** Where each answer with several tools starts and ends: its rows are read as they arrived, and compacted calls first. */
  const answers: Array<[number, number]> = []
  /** One request over the rows there are, then the rows its answer adds while it streams. */
  const request = async (tokens: number, answer: AheadMessage[], agentId?: string) => {
    held = transcript.length
    const generator = hooks.get("turn.step")!($, { turnId: "t", index: 0, model: "opus", messageCount: transcript.length, ...(agentId ? { agentId } : {}) }, async function* () {
      transcript.push(...answer)
      yield { text: "chunk" }
      return { usage: { input_tokens: 10, cache_read_input_tokens: tokens - 20, cache_creation_input_tokens: 5, output_tokens: 5 } }
    })
    let next = await generator.next()
    while (!next.done) next = await generator.next()
    return next.value
  }
  return {
    transcript,
    forks,
    refused,
    files,
    core: () => core,
    /** The wait a compaction gives a summary still being written is over: Claude Code starts its own beside it. */
    waitedAlone: () => slept.resolve(),
    /** One main-thread request (or a sub-agent's, with `agentId`): the user message it sent, then its answer, over `tokens`. */
    async step(tokens: number, agentId?: string) {
      transcript.push(transcript.length === 0
        ? { role: "user", text: `request ${turn}`, toolUses: [] }
        : { role: "user", text: "", toolUses: [], toolResults: [{ tool_use_id: `toolu_${transcript.length - 1}`, text: "x".repeat(40), isError: false }] })
      return request(tokens, [{ role: "assistant", text: `step at ${tokens}`, toolUses: [{ tool_use_id: `toolu_${transcript.length}`, tool: "Read", input: { file_path: `src/file-${transcript.length}.ts` } }] }], agentId)
    },
    /** One main-thread request whose answer calls `count` tools that run, and leave their results, while it still streams. */
    async toolsStep(tokens: number, count: number) {
      if (transcript.length === 0) transcript.push({ role: "user", text: `request ${turn}`, toolUses: [] })
      const start = transcript.length
      const answer = Array.from({ length: count }, (_, index): AheadMessage[] => {
        const id = `toolu_${start}_${index}`
        return [
          { role: "assistant", text: "", toolUses: [{ tool_use_id: id, tool: "Read", input: { file_path: `src/${id}.ts` } }] },
          { role: "user", text: "", toolUses: [], toolResults: [{ tool_use_id: id, text: "x".repeat(40), isError: false }] },
        ]
      }).flat()
      answers.push([start, start + answer.length])
      return request(tokens, answer)
    },
    /** Claude Code compacting: what the hooks answer, or its own compaction (counted in `core`) when they pass it on. */
    async compact(trigger: "auto" | "manual" | "precompute" = "auto", extra: { instructions?: string; agentId?: string; /** Claude Code's own summary is done when this settles. */ own?: Promise<void> } = {}) {
      const messages = transcript.map((message, index) => ({ ...message, handle: `h${index}` }))
      for (const [start, end] of answers) {
        const rows = messages.slice(start, end)
        messages.splice(start, rows.length, ...rows.filter((row) => row.role === "assistant"), ...rows.filter((row) => row.role === "user"))
      }
      const { own, ...event } = extra
      return hooks.get("session.compact")!($, { trigger, messages, ...event }, async () => {
        core++
        await own
        return { messages: [{ role: "user", text: "core summary", toolUses: [] }] }
      })
    },
    endTurn() {
      turn++
      return hooks.get("turn.complete")!($, { turnId: "t" }, async () => ({ text: "" }))
    },
    load: () => hooks.get("session.load")!($, {}, async () => ({ id: "x" })),
  }
}
