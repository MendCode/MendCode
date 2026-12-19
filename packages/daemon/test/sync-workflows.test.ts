import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import type { EnginePort } from "@mendcode/kernel"
import type { SessionId, WorkflowSummary } from "@mendcode/protocol"
import { startDaemon } from "../src"
import { remoteTokens } from "../src/remote"

/**
 * The workflows a hub chat started, seen from a device (docs/sync.md, "Workflows and sub-agents of a hub chat"): listed and marked
 * with the hub, read and controlled there, live, and only with a run token and only for the hub's own chats. Two daemons in this
 * process on temp data dirs; the engine is a scripted echo.
 */
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn() })
const tempDir = (label: string) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), `mend-wf-${label}-`)))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
async function until(check: () => boolean | Promise<boolean>, what: string, ms = 8_000) {
  const start = Date.now()
  while (!(await check())) {
    if (Date.now() - start > ms) throw new Error(`timed out: ${what}`)
    await Bun.sleep(10)
  }
}
const echo = () => ({
  async runTurn(input: { text: string; newItemId(): string; emit(event: unknown): void }) {
    const itemId = input.newItemId()
    input.emit({ type: "item.started", itemId, kind: "agent_message" })
    input.emit({ type: "item.completed", itemId, status: "ok", text: `re: ${input.text}` })
    return { status: "ok" }
  },
  needsCompaction: () => false,
  compact: async () => ({ status: "ok" }),
}) as unknown as EnginePort

async function boot(dir: string, extra: Partial<Parameters<typeof startDaemon>[0]> = {}) {
  const globals: Array<Record<string, unknown>> = []
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "d.sock"), log: () => {}, engine: echo, ...extra })
  const client = createClient({ socketPath: daemon.socketPath, name: "test", reconnect: false, timeoutMs: 10_000, onGlobal: (body) => { globals.push(body as unknown as Record<string, unknown>) } })
  await client.connect()
  let stopped = false
  cleanups.push(async () => { if (stopped) return; stopped = true; client.close(); await daemon.stop() })
  return { dir, daemon, client, globals }
}
type Node = Awaited<ReturnType<typeof boot>>
const human = { kind: "human" as const, id: "look", title: "Look", prompt: "Is it fine?", needs: [] }
const plan = (name: string) => ({ name, objective: "wait for a person", tasks: [human] })
const started = async (hub: Node, directory: string, name: string, originSessionId?: SessionId) => {
  const reply = await hub.client.send({ type: "workflow.start", directory, plan: plan(name), ...(originSessionId ? { originSessionId } : {}) } as never)
  if (!reply.ok) throw new Error(`workflow.start failed: ${JSON.stringify(reply)}`)
  return (reply.result as { workflow: WorkflowSummary }).workflow
}

/** A hub with a project only it has, a chat in it, and a device that syncs it (with a run token or only a sync token). */
async function pair(run: boolean) {
  const hubFolder = path.join(tempDir("hubroot"), "app")
  mkdirSync(hubFolder, { recursive: true })
  const hub = await boot(tempDir("hub"), { listen: "127.0.0.1:0", sync: { leaseMs: 60_000 } })
  const seed = ((await hub.client.send({ type: "session.create", directory: hubFolder })) as unknown as { result: { sessionId: SessionId } }).result.sessionId
  await hub.client.send({ type: "user.submit", sessionId: seed, text: "first", attachments: [] })
  await until(() => hub.daemon.store.lastTurnStatus(seed) === "completed", "the seed turn")
  const here = path.join(tempDir("deviceroot"), "app")
  mkdirSync(here, { recursive: true })
  const dir = tempDir("device")
  const token = remoteTokens(hub.dir).create({ name: "laptop", sync: true, ...(run ? { run: true } : {}) }).token
  mkdirSync(path.join(dir, "remote"), { recursive: true })
  writeFileSync(path.join(dir, "remote", "hub.sync-token"), `${token}\n`, { mode: 0o600 })
  writeFileSync(path.join(dir, "remotes.json"), JSON.stringify({ remotes: { hub: { connect: `127.0.0.1:${hub.daemon.remotePort}` } } }), { mode: 0o600 })
  writeFileSync(path.join(dir, "sync.json"), JSON.stringify({ remote: "hub", tokenFile: path.join(dir, "remote", "hub.sync-token"), pathMap: [{ from: here, to: hubFolder }] }), { mode: 0o600 })
  const device = await boot(dir, { sync: { tickMs: 600_000, leaseMs: 60_000, idleReleaseMs: 600_000 } })
  expect(await device.client.send({ type: "sync.control", input: { action: "now" } } as never)).toMatchObject({ ok: true })
  return { hub, device, seed, hubFolder, here, token }
}
const list = async (node: Node, extra: Record<string, unknown> = {}) => {
  const reply = await node.client.send({ type: "workflow.list", hubs: true, ...extra } as never)
  if (!reply.ok) throw new Error(`workflow.list failed: ${JSON.stringify(reply)}`)
  return reply.result as { workflows: WorkflowSummary[]; hubs?: Array<{ hub: string; note: string }> }
}

test("a run token lists, reads and controls the workflows a hub chat started, marked with the hub and live; other runs stay on the hub", async () => {
  const { hub, device, seed, hubFolder, here } = await pair(true)
  const mine = await started(hub, hubFolder, "from-chat", seed)
  const byHand = await started(hub, hubFolder, "by-hand")
  expect(await list(hub)).toMatchObject({ workflows: [expect.anything(), expect.anything()] })
  const listed = await list(device)
  const found = listed.workflows.find((run) => run.workflowId === mine.workflowId)
  expect(found).toMatchObject({ hub: "hub", directory: here, hubDirectory: hubFolder, state: "needs_input" })
  expect(listed.workflows.some((run) => run.workflowId === byHand.workflowId)).toBe(false)
  expect(listed.hubs).toBeUndefined()
  // The project's own list on the device (its folder) holds it; another folder does not.
  expect((await list(device, { directory: here })).workflows.map((run) => run.workflowId)).toEqual([mine.workflowId])
  expect((await list(device, { directory: tempDir("elsewhere") })).workflows).toEqual([])
  // Detail and the ledger come from the hub.
  expect(await device.client.send({ type: "workflow.get", workflowId: mine.workflowId } as never)).toMatchObject({ ok: true, result: { workflow: { workflowId: mine.workflowId, name: "from-chat" } } })
  expect(await device.client.send({ type: "workflow.export", workflowId: mine.workflowId } as never)).toMatchObject({ ok: true })
  // A run of the hub that its chat did not start is not reachable at all, whatever the device asks.
  const asked = await device.client.send({ type: "workflow.get", workflowId: byHand.workflowId } as never)
  expect(asked.ok).toBe(false)
  // pause, resume, stop, retry and approve go to the hub; the others are refused on the device with the reason.
  const paused = await device.client.send({ type: "workflow.control", workflowId: mine.workflowId, action: "pause" } as never)
  expect(paused).toMatchObject({ ok: true, result: { workflow: { workflowId: mine.workflowId, hub: "hub" } } })
  expect(await device.client.send({ type: "workflow.control", workflowId: mine.workflowId, action: "delete" } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("is done on hub") } })
  expect(await device.client.send({ type: "workflow.control", workflowId: mine.workflowId, action: "resume" } as never)).toMatchObject({ ok: true })
  device.globals.length = 0
  expect(await device.client.send({ type: "workflow.control", workflowId: mine.workflowId, action: "approve", taskId: "look" } as never)).toMatchObject({ ok: true })
  await until(() => hub.daemon.store.workflows.all().find((run) => run.workflowId === mine.workflowId)?.state === "completed", "the hub completed the run")
  // The end reaches the device's terminal by the hub's own frame, without asking again.
  await until(() => device.globals.some((body) => body.type === "workflow.changed" && (body.workflow as WorkflowSummary).workflowId === mine.workflowId && (body.workflow as WorkflowSummary).state === "completed" && (body.workflow as WorkflowSummary).hub === "hub"), "the end of the run reached the device")
  expect(hub.daemon.store.workflows.all().find((run) => run.workflowId === byHand.workflowId)?.state).toBe("needs_input")
}, 30_000)

test("a plain sync token reads no workflow, hears of none, and the device says why", async () => {
  const { hub, device, seed, hubFolder, token } = await pair(false)
  const mine = await started(hub, hubFolder, "from-chat", seed)
  const listed = await list(device)
  expect(listed.workflows).toEqual([])
  expect(listed.hubs).toEqual([{ hub: "hub", note: expect.stringContaining("--sync --run") }])
  const peer = createClient({ name: "plain", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token }, reconnect: false })
  const heard: string[] = []
  const quiet = createClient({ name: "quiet", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token }, reconnect: false, onGlobal: (body) => { heard.push(body.type) } })
  await peer.connect(); await quiet.connect()
  cleanups.push(() => { peer.close(); quiet.close() })
  expect(await peer.send({ type: "workflow.list" } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("only syncs sessions") } })
  expect(await peer.send({ type: "workflow.get", workflowId: mine.workflowId } as never)).toMatchObject({ ok: false })
  await hub.client.send({ type: "workflow.control", workflowId: mine.workflowId, action: "pause" } as never)
  await Bun.sleep(300)
  expect(heard).not.toContain("workflow.changed")
})

test("a run token sees nothing of a run whose chat a device holds, and cannot verify, accept or delete", async () => {
  const { hub, device, seed, hubFolder, token } = await pair(true)
  const mine = await started(hub, hubFolder, "from-chat", seed)
  const peer = createClient({ name: "runner", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token }, reconnect: false })
  await peer.connect()
  cleanups.push(() => peer.close())
  expect(await peer.send({ type: "workflow.control", workflowId: mine.workflowId, action: "accept", reason: "x" } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("done on this machine") } })
  expect(await peer.send({ type: "workflow.control", workflowId: mine.workflowId, action: "verify" } as never)).toMatchObject({ ok: false })
  expect(await peer.send({ type: "workflow.control", workflowId: mine.workflowId, action: "delete" } as never)).toMatchObject({ ok: false })
  expect(await peer.send({ type: "workflow.permissions", workflowId: mine.workflowId, mode: "normal" } as never)).toMatchObject({ ok: false })
  expect(await peer.send({ type: "workflow.list" } as never)).toMatchObject({ ok: true, result: { workflows: [expect.objectContaining({ workflowId: mine.workflowId })] } })
  // A chat with a run waiting is busy on the hub: it is taken once the run ended. Then it is the device's, and the hub's run of it is no longer read by a run token.
  await hub.client.send({ type: "workflow.control", workflowId: mine.workflowId, action: "approve", taskId: "look" } as never)
  await until(async () => (await device.client.send({ type: "sync.control", input: { action: "take", sessionId: seed } } as never)).ok, "the device took the chat")
  expect(await peer.send({ type: "workflow.list" } as never)).toMatchObject({ ok: true, result: { workflows: [] } })
  expect(await peer.send({ type: "workflow.get", workflowId: mine.workflowId } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("no such workflow") } })
})

test("a hub that does not know workflow commands (an older build) gives a plain 'update MendCode' line, lists nothing and asks again later, not at every list", async () => {
  const { createHubWorkflows } = await import("../src/sync/hub-workflows")
  const { SYNC_TOKEN_REFUSAL } = await import("../src/sync/run-peer")
  let asked = 0
  let clock = 1_000
  const hubWorkflows = createHubWorkflows({
    hub: "vps", now: () => clock, hasChats: () => true, local: async () => undefined, toRemote: (directory) => directory, emit: () => {},
    send: async () => { asked++; return { ok: false as const, error: { code: "forbidden", message: SYNC_TOKEN_REFUSAL } } },
  })
  const merged = await hubWorkflows.merge({}, { ok: true, result: { workflows: [] } })
  expect(merged).toMatchObject({ ok: true, result: { workflows: [], hubs: [{ hub: "vps", note: expect.stringContaining("update MendCode on vps") }] } })
  await hubWorkflows.merge({}, { ok: true, result: { workflows: [] } })
  expect(asked).toBe(1)
  clock += 11 * 60_000
  await hubWorkflows.merge({}, { ok: true, result: { workflows: [] } })
  expect(asked).toBe(2)
  // A device with no copy of a hub chat shows no hub line and asks nothing.
  const none = createHubWorkflows({ hub: "vps", now: () => clock, hasChats: () => false, local: async () => undefined, toRemote: (directory) => directory, emit: () => {}, send: async () => { throw new Error("asked") } })
  expect(await none.merge({}, { ok: true, result: { workflows: [] } })).toEqual({ ok: true, result: { workflows: [] } })
})
