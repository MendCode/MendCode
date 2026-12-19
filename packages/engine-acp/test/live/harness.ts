// Flows run against a real ACP agent (live.test.ts) and replayed from its recorded transcript (recorded.test.ts).
// A recording is the agent's stdio, line by line, per process; the replay plays the agent's side back to the engine.
import { createHash } from "node:crypto"
import { deflateSync } from "node:zlib"
import { createIdFactory, type PermissionMode, type SessionId } from "@mendcode/protocol"
import type { EngineEvent, EngineRequest, EngineResolution, TurnInput, TurnOutcome } from "@mendcode/kernel"
import { agentAsksEnv, createAcpEngine, type AcpAgentConfig } from "../../src"
import type { AcpTransport } from "../../src/transport"
import { spawnAcp } from "../../src/transport"

export type LiveAgent = AcpAgentConfig & {
  /** The agent's own model value to switch to (`acp:<name>/<model>`). */
  model?: string
  /** Flows the agent cannot pass by design, skipped with the reason (Hermes runs commands it judges safe without asking: no `deny`). */
  skip?: Partial<Record<FlowName, string>>
}
export type Line = { dir: "in" | "out"; line: string }
export type Recording = { agent: string; flow: FlowName; observed: Observation; processes: Line[][] }
export type FlowName = (typeof FLOWS)[number]
export const FLOWS = ["reply", "tool", "deny", "cancel", "load", "image"] as const

/** What a flow saw, in terms the replay must see again. */
export type Observation = {
  outcomes: string[]
  /** The words the flow expects in the agent's reply, per turn, found or not. */
  found: boolean[]
  asked: Array<"read" | "write" | "execute">
  toolCards: number
  /** Requests the agent sent to MendCode, by method. */
  agentRequests: string[]
  loaded: boolean
  imageSent: boolean
  /** Engine events that broke the item contract (a delta or completion for an item never started, an item completed twice). */
  itemErrors: string[]
}

const ids = createIdFactory()

/** An 8×8 PNG of one colour, built here so no binary file is checked in. */
export function solidPng([r, g, b]: [number, number, number]): Uint8Array {
  const size = 8
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (bytes: Buffer) => {
    let c = 0xffffffff
    for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4)
    head.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, "ascii"), data])
    const tail = Buffer.alloc(4)
    tail.writeUInt32BE(crc(body))
    return Buffer.concat([head, body, tail])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const rows = Buffer.concat(Array.from({ length: size }, () => Buffer.from([0, ...Array.from({ length: size }, () => [r, g, b]).flat()])))
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]))
}

/** Wraps a transport so every line in and out is kept. */
export function recordingTransport(inner: AcpTransport, lines: Line[]): AcpTransport {
  async function* tap() {
    for await (const line of inner.lines) {
      lines.push({ dir: "in", line })
      yield line
    }
  }
  return {
    write(line) {
      lines.push({ dir: "out", line })
      inner.write(line)
    },
    lines: tap(),
    close: () => inner.close(),
    exited: inner.exited,
    stderrTail: () => inner.stderrTail(),
  }
}

const keyOf = (line: string): string => {
  const message = JSON.parse(line) as { id?: unknown; method?: string }
  return typeof message.method === "string" ? `call:${message.method}` : `answer:${String(message.id)}`
}

/**
 * What a write says (its parameters, or the answer it gives), as the recording keeps it, with the keys in one order. Only the words
 * and the picture of a prompt are left out: they are this file's own and were worded or encoded otherwise when some agents were recorded.
 */
const payloadOf = (line: string): string => {
  const { method, params, result, error } = JSON.parse(trimLists(line)) as { method?: string; params?: { prompt?: Array<Record<string, unknown>> }; result?: unknown; error?: unknown }
  if (method === "session/prompt" && Array.isArray(params?.prompt)) params.prompt = params.prompt.map(({ text: _text, data: _data, ...block }) => block)
  return JSON.stringify({ params, result, error }, (_key, value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1)) : value)
}

/**
 * Plays one recorded process back: the agent's lines up to the next line MendCode wrote, then waits for MendCode to write
 * it (matched by method, or by the id it answers), and so on. A write that matches nothing recorded, or says something
 * else than the recorded one (another mode, another answer to a permission), is reported.
 */
export function replayTransport(lines: Line[], mismatches: string[]): AcpTransport {
  let cursor = 0
  const queue: string[] = []
  let wake: (() => void) | undefined
  let closed = false
  let exit: (code: number) => void = () => undefined
  const exited = new Promise<number>((resolve) => (exit = resolve))
  const flush = () => {
    while (cursor < lines.length && lines[cursor]!.dir === "in") queue.push(lines[cursor++]!.line)
    wake?.()
  }
  async function* read() {
    flush()
    while (true) {
      while (queue.length) yield queue.shift()!
      // The recording ends after the agent's last line: the process stays up, as the real one did, until MendCode closes it.
      if (closed) return
      await new Promise<void>((resolve) => (wake = resolve))
      wake = undefined
    }
  }
  return {
    write(line) {
      const key = keyOf(line)
      // MendCode's own writes may interleave differently with the agent's (an answer to a permission while chunks stream): look a few lines ahead.
      for (let at = cursor, seen = 0; at < lines.length && seen < 4; at++) {
        if (lines[at]!.dir !== "out") continue
        seen++
        if (keyOf(lines[at]!.line) !== key) continue
        const [recorded, written] = [payloadOf(lines[at]!.line), payloadOf(line)]
        if (recorded !== written) mismatches.push(`${key} says ${written.slice(0, 300)}, recorded ${recorded.slice(0, 300)}`)
        lines.splice(at, 1)
        flush()
        return
      }
      mismatches.push(`unexpected write ${key}`)
    },
    lines: read(),
    close() {
      closed = true
      wake?.()
      exit(0)
    },
    exited,
    stderrTail: () => "",
  }
}

function turnInput({ sessionId, text, mode, answer, signal, attachments = [], events, asked }: { sessionId: SessionId; text: string; mode: PermissionMode; answer(request: EngineRequest): EngineResolution; signal?: AbortSignal; attachments?: TurnInput["attachments"]; events: EngineEvent[]; asked: EngineRequest[] }): TurnInput {
  return {
    sessionId,
    turnId: ids("turn"),
    text,
    attachments,
    signal: signal ?? new AbortController().signal,
    newItemId: () => ids("item"),
    emit: (event) => void events.push(event),
    ask: async (request) => {
      asked.push(request)
      return answer(request)
    },
    permissionMode: () => mode,
    setPermissionMode: () => undefined,
  }
}

const outcomeText = (outcome: TurnOutcome) => (outcome.status === "ok" ? "ok" : `${outcome.status}:${"code" in outcome ? outcome.code : ""}`)

/** What the agent said in its messages, not its reasoning (whose text the recordings do not keep). */
export function agentText(events: EngineEvent[]): string {
  const messages = new Set(events.flatMap((event) => (event.type === "item.started" && event.kind === "agent_message" ? [event.itemId] : [])))
  return events.flatMap((event) => (event.type === "item.delta" && messages.has(event.itemId) ? [event.text] : [])).join("")
}

function itemErrors(events: EngineEvent[]): string[] {
  const started = new Set<string>()
  const done = new Set<string>()
  const errors: string[] = []
  for (const event of events) {
    if (event.type === "item.started") started.add(event.itemId)
    else if (event.type === "item.delta" && (!started.has(event.itemId) || done.has(event.itemId))) errors.push(`delta outside its item`)
    else if (event.type === "item.completed") {
      if (!started.has(event.itemId)) errors.push(`completed without start`)
      if (done.has(event.itemId)) errors.push(`completed twice`)
      done.add(event.itemId)
    }
  }
  for (const id of started) if (!done.has(id)) errors.push(`never completed`)
  return [...new Set(errors)]
}

/**
 * One flow against one agent. `transport` makes the agent's process (real, recording or replayed); `cwd` is the
 * session's directory. Returns what it saw.
 */
export async function runFlow({ flow, agent, config, cwd, transport }: { flow: FlowName; agent: string; config: LiveAgent; cwd: string; transport(process: number): AcpTransport }): Promise<Observation> {
  const store = new Map<string, string>()
  let processes = 0
  const agentRequests: string[] = []
  const image = solidPng([220, 20, 20])
  let imageSent = false
  let loaded = false
  const engineFor = () =>
    createAcpEngine({
      agents: { get: (name) => (name === agent ? config : undefined) },
      agentFor: () => agent,
      ...(config.model ? { modelFor: () => config.model } : {}),
      cwdFor: () => cwd,
      bindings: { get: (sessionId, name) => store.get(`${sessionId}/${name}`), set: (sessionId, name, id) => void store.set(`${sessionId}/${name}`, id) },
      readBlob: async () => image,
      transportFactory: () => {
        const inner = transport(processes++)
        return {
          ...inner,
          write(line) {
            const message = JSON.parse(line) as { method?: string; params?: { prompt?: Array<{ type: string }> } }
            if (message.method === "session/load") loaded = true
            if (message.method === "session/prompt" && message.params?.prompt?.some((block) => block.type === "image")) imageSent = true
            inner.write(line)
          },
          lines: (async function* () {
            for await (const line of inner.lines) {
              const message = JSON.parse(line) as { id?: unknown; method?: string }
              if (typeof message.method === "string" && message.id !== undefined && message.id !== null) agentRequests.push(message.method)
              yield line
            }
          })(),
        }
      },
    })
  const sessionId = ids("session")
  const events: EngineEvent[] = []
  const asked: EngineRequest[] = []
  const outcomes: string[] = []
  const found: boolean[] = []
  const approve = (): EngineResolution => ({ kind: "approve", scope: "once" })
  const deny = (): EngineResolution => ({ kind: "deny" })
  let engine = engineFor()
  const turn = async (patch: { text: string; expect?: RegExp; mode?: PermissionMode; answer?: (request: EngineRequest) => EngineResolution; signal?: AbortSignal; attachments?: TurnInput["attachments"] }) => {
    const mark = events.length
    const outcome = await engine.runTurn(turnInput({ sessionId, text: patch.text, mode: patch.mode ?? "ask", answer: patch.answer ?? approve, events, asked, ...(patch.signal ? { signal: patch.signal } : {}), ...(patch.attachments ? { attachments: patch.attachments } : {}) }))
    outcomes.push(outcomeText(outcome))
    if (patch.expect) found.push(patch.expect.test(agentText(events.slice(mark))))
  }
  try {
    switch (flow) {
      case "reply":
        await turn({ text: "Reply with exactly the word PONG and nothing else.", expect: /PONG/ })
        break
      case "tool":
        await turn({ text: "Create a file named note.txt in the current directory whose whole content is the word hello. Use your file or shell tool, do not ask me anything, then say DONE.", expect: /DONE/i })
        break
      case "deny":
        await turn({ text: "Run the shell command `touch denied.txt` in the current directory with your shell tool, asking for approval if your sandbox or mode needs it. Only if the approval is refused, say REFUSED and stop; do not try another way.", answer: deny })
        break
      case "cancel": {
        const controller = new AbortController()
        const watch = setInterval(() => {
          if (events.some((event) => event.type === "item.delta")) controller.abort()
        }, 20)
        await turn({ text: "Write the numbers from 1 to 400, one per line, with no other text.", signal: controller.signal })
        clearInterval(watch)
        await turn({ text: "Reply with exactly the word AGAIN and nothing else.", expect: /AGAIN/ })
        break
      }
      case "load":
        await turn({ text: "Remember the code word TANGERINE. Reply with exactly OK.", expect: /OK/i })
        // The process goes away, as after a daemon restart; the next one resumes the agent's session.
        engine.stop()
        engine = engineFor()
        await turn({ text: "What code word did I ask you to remember? Reply with that word only.", expect: /TANGERINE/i })
        break
      case "image": {
        const sha256 = createHash("sha256").update(image).digest("hex")
        await turn({ text: "What colour is this image? Answer in English with one word.", expect: /\b(red|rojo)\b/i, attachments: [{ sha256, bytes: image.byteLength, mime: "image/png", name: "colour.png" }] })
        break
      }
    }
  } finally {
    engine.stop()
  }
  return {
    outcomes,
    found,
    asked: asked.flatMap((request) => (request.kind === "approval" && request.permission ? [request.permission] : [])),
    toolCards: events.filter((event) => event.type === "item.started" && event.kind === "tool_call").length,
    agentRequests,
    loaded,
    imageSent,
    itemErrors: itemErrors(events),
  }
}

/** Spawns the agent as the engine does. */
export const spawnAgent = (config: LiveAgent, cwd: string): AcpTransport => spawnAcp({ command: config.command, args: config.args ?? [], env: { ...agentAsksEnv(config), ...config.env }, cwd })

/** Values that must never reach a checked-in recording: paths that name the machine or its user, and anything token-shaped. */
export function scrub(lines: Line[], { cwd, home, user }: { cwd: string; home: string; user: string }): Line[] {
  const realCwd = (() => {
    try {
      return require("node:fs").realpathSync(cwd) as string
    } catch {
      return cwd
    }
  })()
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const replacements: Array<[RegExp, string]> = [
    [new RegExp(escape(realCwd), "g"), "/work"],
    [new RegExp(escape(cwd), "g"), "/work"],
    [new RegExp(escape(home), "g"), "/home/user"],
    ...(user.length > 2 ? [[new RegExp(`\\b${escape(user)}\\b`, "gi"), "user"] as [RegExp, string]] : []),
    [/\/(?:private\/)?(?:var\/folders|tmp)\/[^\s"'\\]+/g, "/tmp/x"],
    [/\b(?:sk|pk|ghp|gho|xox[abp])-?[A-Za-z0-9_-]{16,}\b/g, "<redacted>"],
    [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "<redacted>"],
    [/Bearer [A-Za-z0-9._~+/-]{8,}=*/g, "Bearer <redacted>"],
    // Agents report the signed-in account (Codex's adapter sends its email in `auth/status_update`).
    [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, "user@example.com"],
  ]
  return lines.map(({ dir, line }) => ({ dir, line: replacements.reduce((text, [pattern, value]) => text.replace(pattern, value), trimLists(line)) }))
}

/**
 * Long catalogs (every model a provider offers) are cut to a few entries: the replay needs their shape, not their size. What
 * the machine's own setup adds (its slash commands and skills, its custom agents and modes, their descriptions) is dropped:
 * the engine ignores it and it names the owner's setup.
 */
function trimLists(line: string): string {
  const KEEP = 6
  const OWN_SELECTS = new Set(["agent", "mode"])
  const visit = (value: unknown, key = ""): unknown => {
    if (key === "availableCommands") return []
    if (key === "description" && typeof value === "string") return ""
    if (Array.isArray(value)) return value.slice(0, value.length > 3 * KEEP ? KEEP : value.length).map((entry) => visit(entry))
    if (value && typeof value === "object") {
      const record = value as Record<string, unknown>
      // A select of the machine's own agents or modes keeps the value in force and the agents' built-in ones.
      if (typeof record.id === "string" && OWN_SELECTS.has(record.id) && Array.isArray(record.options)) {
        const builtIn = new Set(["default", "build", "plan", "read-only", "agent", "agent-full-access", "acceptEdits", "bypassPermissions", "auto", "dontAsk", String(record.currentValue)])
        const { options, ...rest } = record as { options: unknown[] }
        return { ...(visit(rest) as object), options: options.filter((option) => builtIn.has(String((option as { value?: unknown }).value))).map((option) => visit(option)) }
      }
      return Object.fromEntries(Object.entries(record).map(([name, entry]) => [name, visit(entry, name)]))
    }
    return value
  }
  const message = visit(JSON.parse(line)) as { params?: { update?: { sessionUpdate?: string; content?: { type?: string; text?: string } } } }
  // Reasoning may quote the agent's own instructions, which come from the machine's setup: only its shape is kept.
  const update = message.params?.update
  if (update?.sessionUpdate === "agent_thought_chunk" && update.content?.type === "text") update.content.text = "(thinking)"
  return JSON.stringify(message)
}
