import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createNativeEngine, createResponsesProvider, memoryHistory, type HistoryPort, type ModelMessage } from "@mendcode/engine-native"
import { createIdFactory, type BlobRef } from "@mendcode/protocol"
import { openStore } from "@mendcode/store"

const ids = createIdFactory()
const png = Buffer.from("89504e470d0a1a0a0000000d494844520000000100000001", "hex")
const webp = Buffer.from("RIFF0000WEBP")
const original = `data:image/png;base64,${png.toString("base64")}`
const light = `data:image/webp;base64,${webp.toString("base64")}`
type Input = { content: string | { type: string; image_url?: string }[] }[]
const images = (input: Input) => input.flatMap(item => Array.isArray(item.content) ? item.content.flatMap(part => part.image_url ?? []) : [])

async function fixture(run: (f: ReturnType<typeof setup>) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "light-images-"))
  const f = setup(dir)
  try { await run(f) } finally { f.store.close(); rmSync(dir, { recursive: true, force: true }) }
}

function setup(dir: string) {
  let store = openStore({ dir })
  const ref = store.putBlob(png, "image/png")
  const requests: Input[] = []
  const session = () => {
    const id = ids("session")
    store.createSession({ id, directory: dir, title: "user" })
    return id
  }
  const sessionId = session()
  const history: HistoryPort = {
    load: async id => JSON.parse(JSON.stringify(store.engineMessages.load(id, "native"))),
    save: async (id, messages) => store.engineMessages.save(id, "native", messages),
    replace: async (id, messages) => store.engineMessages.replace(id, "native", messages),
  }
  const state = { retry: false, generate: false, conversions: 0 }
  function engine(options: Partial<Parameters<typeof createNativeEngine>[0]> = {}) {
    const provider = createResponsesProvider({ id: "chatgpt", model: "test", baseUrl: "https://example.com", headers: async () => ({}), fetch: async (_, init) => {
      requests.push(JSON.parse(String(init.body)).input)
      if (state.retry) { state.retry = false; return new Response("busy", { status: 503 }) }
      const item = { type: "image_generation_call", id: "image", status: "completed", result: png.toString("base64") }
      const extra = state.generate ? `data: ${JSON.stringify({ type: "response.output_item.done", item })}\n\n` : ""
      state.generate = false
      return new Response(extra + 'data: {"type":"response.output_text.delta","delta":"ok"}\n\ndata: {"type":"response.completed","response":{}}\n\n')
    } })
    return createNativeEngine({ provider: { ...provider, idFor: model => model?.startsWith("unknown:") ? "chatgpt" : model?.split(":")[0] ?? "chatgpt" }, history, tools: [], cwdFor: () => dir, system: () => "system", compactionPrompt: "summarize", sleep: async () => {},
      readBlob: async ref => store.readBlob(ref.sha256), storeBlob: async (bytes, mime) => store.putBlob(bytes, mime),
      modelImage: async () => { state.conversions++; return { bytes: webp, mime: "image/webp" } }, ...options })
  }
  const turn = (attachments: BlobRef[] = [], id = sessionId) => ({ sessionId: id, turnId: ids("turn"), text: "new", attachments, signal: new AbortController().signal, permissionMode: () => "ask" as const, setPermissionMode() {}, newItemId: () => ids("item"), emit() {}, ask: async () => ({ kind: "deny" as const }) })
  return { dir, session, sessionId, turn, ref, requests, history, state, engine, get store() { return store }, reopen() { store.close(); store = openStore({ dir }) } }
}

test("a context hook returning its messages reuses the prepared image only for the new message", () => fixture(async f => {
  await f.history.save(f.sessionId, [{ role: "user", content: "old", attachments: [f.ref] }])
  let calls = 0
  const engine = f.engine({
    hooks: {
      has: name => name === "context",
      context: async ({ messages }) => { calls++; return messages },
    },
    modelImage: async () => ++f.state.conversions === 1 ? { bytes: webp, mime: "image/webp" } : undefined,
  })
  await engine.runTurn(f.turn([f.ref]))
  expect(calls).toBeGreaterThan(0)
  expect(f.state.conversions).toBe(1)
  expect(images(f.requests[0]!)).toEqual([original, light])
  const saved = await f.history.load(f.sessionId)
  if (saved === undefined) throw new Error("Expected saved history")
  const users = saved.filter(message => message.role === "user")
  expect(users.map(message => message.lightImages)).toEqual([undefined, [0]])
  expect(JSON.stringify(saved)).not.toMatch(/"(images|documents|layout|base64)":/)
}))

test("an existing copy never promotes old user or tool images; the next request repeats the whole prefix", () => fixture(async f => {
  const history = memoryHistory()
  await history.save(f.sessionId, ["old", "[image from read call]"].map(content => ({ role: "user", content, attachments: [f.ref] })))
  await f.store.modelImage(f.ref, async () => webp)
  const engine = f.engine({ history, modelImage: ref => f.store.modelImage(ref, async () => webp) })
  await engine.runTurn(f.turn([f.ref]))
  expect(images(f.requests[0]!)).toEqual([original, original, light])
  await engine.runTurn(f.turn())
  expect(f.requests[1]!.slice(0, f.requests[0]!.length)).toEqual(f.requests[0]!)
}))

test("restart, full and partial forks, rewind and sync preserve per-message choices", () => fixture(async f => {
  const { sessionId, ref, history } = f
  await history.save(sessionId, [{ role: "user", content: "old", attachments: [ref] }])
  const first = f.turn([ref])
  f.store.sessionSink.append({ type: "turn.started", sessionId, turnId: first.turnId, queueId: ids("queue") })
  await f.engine().runTurn({ ...first, turnOptions: { noReply: true } })
  f.store.sessionSink.append({ type: "turn.completed", sessionId, turnId: first.turnId })
  f.reopen()
  const saved = f.store.engineMessages.load(sessionId, "native")
  expect(saved[1]).toMatchObject({ lightImages: [0], attachments: [ref] })
  expect(JSON.stringify(saved)).not.toMatch(/"(images|documents|layout|base64)":/)
  const { content, attachments } = JSON.parse(JSON.stringify(saved[1]))
  expect({ content, attachments }).toEqual({ content: expect.stringContaining("new"), attachments: [ref] })
  const second = f.turn()
  f.store.sessionSink.append({ type: "turn.started", sessionId, turnId: second.turnId, queueId: ids("queue") })
  await f.engine().runTurn(second)
  f.store.sessionSink.append({ type: "turn.completed", sessionId, turnId: second.turnId })
  const full = f.session(), partial = f.session()
  f.store.copyConversation(sessionId, full)
  f.store.forkConversation(sessionId, partial, { throughTurnId: first.turnId, cuts: { native: 2 } })
  f.store.rewindTurns({ sessionId, turnIds: [second.turnId], cuts: { native: 2 } })
  for (const id of [sessionId, full, partial]) {
    expect(f.store.engineMessages.load(id, "native").slice(0, 2)).toEqual(saved)
    await f.engine().runTurn(f.turn([], id))
    expect(images(f.requests.at(-1)!)).toEqual([original, light])
  }
  const peer = openStore({ dir: join(f.dir, "peer") })
  try {
    peer.projectSync.replay(f.store.readAfter(sessionId, 0, 100), saved)
    expect(peer.engineMessages.load(sessionId, "native")).toEqual(saved)
    const synced = memoryHistory()
    await synced.save(sessionId, JSON.parse(JSON.stringify(peer.engineMessages.load(sessionId, "native"))))
    await f.engine({ history: synced }).runTurn(f.turn())
    expect(images(f.requests.at(-1)!)).toEqual([original, light])
  } finally { peer.close() }
  expect(f.state.conversions).toBe(6)
}))

for (const failure of ["throw", "empty", "original", "no saving"]) test(`${failure} stays original across retry and restart, not a later message`, () => fixture(async f => {
  let calls = 0
  const engine = f.engine({ modelImage: async () => {
    if (++calls > 1) return { bytes: webp, mime: "image/webp" }
    if (failure === "throw") throw new Error("conversion failed")
    if (failure === "empty") return undefined
    return { bytes: png, mime: failure === "original" ? "image/png" : "image/webp" }
  } })
  f.state.retry = true
  await engine.runTurn(f.turn([f.ref]))
  expect(f.requests.map(images)).toEqual([[original], [original]])
  await engine.runTurn(f.turn([f.ref]))
  expect(images(f.requests.at(-1)!)).toEqual([original, light])
  expect(calls).toBe(2)
  f.reopen()
  await f.engine().runTurn(f.turn())
  expect(images(f.requests.at(-1)!)).toEqual([original, light])
}))

test("marks use attachment indices, not token order; malformed marks and missing blobs degrade safely", () => fixture(async f => {
  const pdf = f.store.putBlob(Buffer.from("%PDF"), "application/pdf"), text = f.store.putBlob(Buffer.from("paste"), "text/plain")
  f.store.engineMessages.save(f.sessionId, "native", [{ role: "user", content: "old", attachments: [f.ref, { ...f.ref, sha256: "0".repeat(64) }], lightImages: [0, 3, "1"] }])
  let calls = 0
  const engine = f.engine({ modelImage: async () => ++calls === 1 ? { bytes: png, mime: "image/png" } : { bytes: webp, mime: "image/webp" } })
  await engine.runTurn({ ...f.turn([pdf, { ...f.ref, label: "[Image #1]" }, text, { ...f.ref, label: "[Image #2]" }]), text: "[Image #2] then [Image #1]" })
  expect(f.store.engineMessages.load(f.sessionId, "native")[1]).toMatchObject({ lightImages: [3] })
  expect(images(f.requests[0]!)).toEqual([original, light, original])
  expect(JSON.stringify(f.requests[0])).toContain("[1 attachment(s) no longer available]")
  expect(JSON.stringify(f.requests[0])).toContain("paste")
  expect(JSON.stringify(f.requests[0])).toContain("input_file")
}))

for (const route of ["openai", "anthropic", "chatgpt", "unknown", "local"]) test(`turn override routes new images to ${route}`, () => fixture(async f => {
  await f.engine().runTurn({ ...f.turn([f.ref]), selection: { model: { model: `${route}:test` } } })
  const enabled = !["unknown", "local"].includes(route)
  expect(images(f.requests[0]!)).toEqual([enabled ? light : original])
  expect(f.state.conversions).toBe(Number(enabled))
}))

test("concurrent preparation shares a conversion, not the decision for older messages", () => fixture(async f => {
  const gate = Promise.withResolvers<void>()
  const engine = f.engine({ modelImage: async () => { f.state.conversions++; await gate.promise; return { bytes: webp, mime: "image/webp" } } })
  await f.history.save(f.sessionId, [{ role: "user", content: "old", attachments: [f.ref] }])
  const turns = [engine.runTurn(f.turn([f.ref])), engine.runTurn(f.turn([f.ref], f.session()))]
  await Bun.sleep(0)
  gate.resolve()
  await Promise.all(turns)
  expect(f.state.conversions).toBe(1)
  expect(f.requests.map(images)).toContainEqual([original, light])
}))

test("mentions, generated pictures and queued messages are marked before persistence", () => fixture(async f => {
  writeFileSync(join(f.dir, "shot.png"), png)
  f.state.generate = true
  const queue = [{ text: "queued", attachments: [f.ref] }]
  const engine = f.engine()
  await engine.runTurn({ ...f.turn(), text: "inspect @shot.png", takeQueued: async () => queue.shift() })
  const pictures = (await f.history.load(f.sessionId))!.filter(m => m.role === "user" && m.attachments?.length)
  expect(pictures).toHaveLength(3)
  for (const m of pictures) expect(m).toMatchObject({ lightImages: [0] })
  await engine.runTurn(f.turn())
  expect(images(f.requests.at(-1)!)).toEqual([light, light, light])
}))

test("eviction regenerates the marked copy; a temporary failure never rewrites the mark", () => fixture(async f => {
  let available = true
  const engine = f.engine({ modelImage: ref => f.store.modelImage(ref, async () => { f.state.conversions++; return available ? webp : undefined }) })
  await engine.runTurn(f.turn([f.ref]))
  const file = join(f.dir, "model-images", f.ref.sha256)
  rmSync(file)
  available = false
  await engine.runTurn(f.turn())
  available = true
  await engine.runTurn(f.turn())
  expect(f.requests.map(images)).toEqual([[light], [original], [light]])
  expect(f.state.conversions).toBe(3)
  expect(f.store.engineMessages.load(f.sessionId, "native")[0]).toMatchObject({ lightImages: [0] })
}))

test("compaction prepares the summary's own resume images", () => fixture(async f => {
  const messages: ModelMessage[] = [{ role: "user", content: "old", attachments: [f.ref] }]
  for (let i = 0; i < 20; i++) messages.push({ role: "assistant", content: "answer".repeat(500), toolCalls: [] }, { role: "user", content: `continue ${i}` })
  await f.history.save(f.sessionId, messages)
  const engine = f.engine()
  expect(await engine.compact(f.turn())).toMatchObject({ compacted: true })
  expect(f.store.engineMessages.first(f.sessionId, "native")).toMatchObject({ attachments: [f.ref], lightImages: [0] })
}))
