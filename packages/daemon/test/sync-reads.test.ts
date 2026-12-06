import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import type { EnginePort } from "@mendcode/kernel"
import type { SessionEvent, SessionId } from "@mendcode/protocol"
import { startDaemon } from "../src"
import { remoteTokens } from "../src/remote"
import { canonical } from "../src/sync/ingest"

/**
 * The sub-agents and workflow tasks of a hub chat, seen from a device (docs/sync.md, "Workflows and sub-agents of a hub chat"): copied
 * read-only the first time someone opens one, followed live while it is open, cancelled on the hub, and nothing of them is copied before
 * that. Two daemons in this process on temp data dirs; the engine echoes, "stream" writes words steadily.
 */
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn() })
const tempDir = (label: string) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), `mend-kids-${label}-`)))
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
const WORDS = 20
const engine = () => ({
  async runTurn(input: { text: string; newItemId(): string; emit(event: unknown): void; signal?: AbortSignal; ask(request: Record<string, unknown>): Promise<{ kind: string }> }) {
    const itemId = input.newItemId()
    input.emit({ type: "item.started", itemId, kind: "agent_message" })
    const answer = input.text.startsWith("ask") ? (await input.ask({ kind: "approval", title: "run it", detail: "echo hi", tool: "bash", permission: "execute" })).kind : "none"
    if (input.text.startsWith("stream")) for (let i = 0; i < WORDS && !input.signal?.aborted; i++) { input.emit({ type: "item.delta", itemId, text: `w${i} ` }); await Bun.sleep(30) }
    input.emit({ type: "item.completed", itemId, status: "ok", text: `re: ${input.text} (${answer})` })
    return { status: "ok" }
  },
  needsCompaction: () => false,
  compact: async () => ({ status: "ok" }),
}) as unknown as EnginePort

async function boot(dir: string, extra: Partial<Parameters<typeof startDaemon>[0]> = {}) {
  const globals: Array<Record<string, unknown>> = []
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "d.sock"), log: () => {}, engine, ...extra })
  const client = createClient({ socketPath: daemon.socketPath, name: "test", reconnect: false, timeoutMs: 10_000, onGlobal: (body) => { globals.push(body as unknown as Record<string, unknown>) } })
  await client.connect()
  let stopped = false
  cleanups.push(async () => { if (stopped) return; stopped = true; client.close(); await daemon.stop() })
  return { dir, daemon, client, globals }
}
type Node = Awaited<ReturnType<typeof boot>>
const events = (node: Node, sessionId: SessionId): SessionEvent[] => {
  const out: SessionEvent[] = []
  for (;;) {
    const page = node.daemon.store.readExactAfter(sessionId, out.at(-1)?.seq ?? 0, 1000)
    if (!page.length) return out
    out.push(...page)
  }
}
const bare = (list: SessionEvent[]) => list.map((event) => canonical(event.type === "session.created" ? { ...event, directory: "" } : event))
const turnsDone = (node: Node, sessionId: SessionId) => events(node, sessionId).filter((event) => event.type === "turn.completed").length


const git = (cwd: string, ...args: string[]) => Bun.spawnSync(["git", ...args], { cwd, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } })

/** A hub with a git project only it has (one change not committed), a chat in it; a device that maps it to another folder and syncs (run token or plain). */
async function pair(run: boolean) {
  const hubFolder = path.join(tempDir("hubroot"), "app")
  mkdirSync(hubFolder, { recursive: true })
  git(hubFolder, "init", "-q")
  writeFileSync(path.join(hubFolder, "hub-only.txt"), "one\n")
  writeFileSync(path.join(hubFolder, "notes.md"), "key = sk-live-abcdefghijklmnopqrstuvwxyz0123456789\n")
  git(hubFolder, "add", "."); git(hubFolder, "commit", "-qm", "first")
  writeFileSync(path.join(hubFolder, "hub-only.txt"), "one\ntwo on the hub\n")
  symlinkSync("/etc/hosts", path.join(hubFolder, "link"))
  const hub = await boot(tempDir("hub"), { listen: "127.0.0.1:0", sync: { leaseMs: 60_000 } })
  const seed = ((await hub.client.send({ type: "session.create", directory: hubFolder } as never)) as unknown as { result: { sessionId: SessionId } }).result.sessionId
  await hub.client.send({ type: "user.submit", sessionId: seed, text: "first", attachments: [] })
  await until(() => events(hub, seed).filter((event) => event.type === "turn.completed").length === 1, "the chat's turn")
  const here = path.join(tempDir("deviceroot"), "app")
  mkdirSync(here, { recursive: true })
  writeFileSync(path.join(here, "mac-only.txt"), "this machine's file\n")
  const dir = tempDir("device")
  const token = remoteTokens(hub.dir).create({ name: "laptop", sync: true, ...(run ? { run: true } : {}) }).token
  mkdirSync(path.join(dir, "remote"), { recursive: true })
  writeFileSync(path.join(dir, "remote", "hub.sync-token"), `${token}\n`, { mode: 0o600 })
  writeFileSync(path.join(dir, "remotes.json"), JSON.stringify({ remotes: { hub: { connect: `127.0.0.1:${hub.daemon.remotePort}` } } }), { mode: 0o600 })
  writeFileSync(path.join(dir, "sync.json"), JSON.stringify({ remote: "hub", tokenFile: path.join(dir, "remote", "hub.sync-token"), pathMap: [{ from: here, to: hubFolder }] }), { mode: 0o600 })
  const device = await boot(dir, { sync: { tickMs: 600_000, leaseMs: 60_000, idleReleaseMs: 600_000 } })
  expect(await device.client.send({ type: "sync.control", input: { action: "now" } } as never)).toMatchObject({ ok: true })
  return { hub, device, seed, here, hubFolder, token }
}

test("with a run token the folder reads of a hub chat come from the hub's folder, not this machine's copy", async () => {
  const { hub, device, seed, here, hubFolder } = await pair(true)
  const at = { directory: here, sessionId: seed }
  const changes = await device.client.send({ type: "changes.query", ...at } as never)
  expect(JSON.stringify(changes)).toContain("hub-only.txt")
  expect(JSON.stringify(changes)).toContain("two on the hub")
  expect(JSON.stringify(changes)).not.toContain("mac-only")
  expect(await device.client.send({ type: "git.status", ...at } as never)).toMatchObject({ ok: true, result: { unstaged: 1, untracked: 1 } })
  expect(JSON.stringify(await device.client.send({ type: "files.search", ...at, query: "only" } as never))).toContain("hub-only.txt")
  expect(JSON.stringify(await device.client.send({ type: "files.search", ...at, query: "only" } as never))).not.toContain("mac-only")
  expect(await device.client.send({ type: "file.view", ...at, path: "hub-only.txt" } as never)).toMatchObject({ ok: true })
  expect(JSON.stringify(await device.client.send({ type: "file.view", ...at, path: "hub-only.txt" } as never))).toContain("two on the hub")
  // The hub's own rules: secrets are masked, a path out of the folder and a link out of it are refused.
  const viaDevice = await device.client.send({ type: "file.view", ...at, path: "notes.md" } as never) as unknown as { result: { rows: string[] } }
  const onHub = await hub.client.send({ type: "file.view", directory: hubFolder, path: "notes.md" } as never) as unknown as { result: { rows: string[] } }
  expect(viaDevice.result.rows).toEqual(onHub.result.rows)
  expect(await device.client.send({ type: "file.view", ...at, path: "../outside.txt" } as never)).toMatchObject({ result: { kind: "outside" } })
  expect(JSON.stringify(await device.client.send({ type: "file.view", ...at, path: "link" } as never))).not.toContain("localhost")
  expect(await device.client.send({ type: "background.list", sessionId: seed } as never)).toMatchObject({ ok: true, result: { tasks: [] } })
  // The test engine has no context report: the hub\'s own answer comes back as it gave it.
  expect(await device.client.send({ type: "context.query", sessionId: seed } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("context report") } })
  // Without the chat, the same command reads this machine's own folder, as before.
  expect(JSON.stringify(await device.client.send({ type: "files.search", directory: here, query: "only" } as never))).toContain("mac-only")
}, 40_000)

test("a plain token gets no folder read, and a run token gets only the folder of a chat no device holds", async () => {
  const plain = await pair(false)
  expect(await plain.device.client.send({ type: "git.status", directory: plain.here, sessionId: plain.seed } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("--sync --run") } })
  const { hub, device, seed, here, hubFolder, token } = await pair(true)
  const peer = createClient({ name: "runner", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token }, reconnect: false })
  await peer.connect()
  cleanups.push(() => peer.close())
  expect(await peer.send({ type: "git.status", directory: hubFolder, sessionId: seed } as never)).toMatchObject({ ok: true })
  expect(await peer.send({ type: "git.status", directory: path.dirname(hubFolder), sessionId: seed } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("not another") } })
  expect(await peer.send({ type: "git.status", directory: hubFolder } as never)).toMatchObject({ ok: false })
  expect(await peer.send({ type: "changes.query", directory: "/", sessionId: seed } as never)).toMatchObject({ ok: false })
  await until(async () => (await device.client.send({ type: "sync.control", input: { action: "take", sessionId: seed } } as never)).ok, "the device took the chat")
  expect(await peer.send({ type: "git.status", directory: hubFolder, sessionId: seed } as never)).toMatchObject({ ok: false, error: { message: expect.stringContaining("no such chat") } })
  void here
}, 40_000)
