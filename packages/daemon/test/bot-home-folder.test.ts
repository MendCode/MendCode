import { afterEach, expect, spyOn, test } from "bun:test"
import * as clients from "@mendcode/client"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient, type CommandInput } from "@mendcode/client"
import { z } from "zod"
import { parseAgentFile } from "@mendcode/packages"
import { AGENT_CALLER_CAPABILITY, AgentCreateReport, AgentInfo, AgentsReport, BotIdentity, BotListReport, SessionCreate, SessionId } from "@mendcode/protocol"
import { botPeerRefusal } from "../src/bot-peer"
import { deviceId, devicePath } from "../src/pr-review/device"
import { remoteTokens } from "../src/remote"
import { boot, put, type NativeHarness } from "./native-harness"

const harnesses: NativeHarness[] = []
const current: ReturnType<typeof createClient>[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const client of current.splice(0)) client.close()
  for (const h of harnesses.splice(0).reverse()) await h.cleanup()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
async function start(options: Parameters<typeof boot>[0] = {}) {
  const dir = options.dir ?? realpathSync(mkdtempSync(path.join(tmpdir(), "bot-home-")))
  if (!options.dir) dirs.push(dir)
  remoteTokens(dir).create({ name: "user" })
  const h = await boot({ http: true, dir, ...options })
  harnesses.push(h)
  const client = createClient({ socketPath: h.daemon.socketPath, name: "user", capabilities: ["bot-home"] })
  current.push(client)
  await client.connect()
  return { ...h, legacy: h.client, client }
}
const save = { type: "bot.save", create: false, name: "review", prompt: "Review." } as const
const open = { type: "session.create", agent: save.name } as const
const remote = { directory: '/srv/app: "x" # y ', deviceId: "Office-1" }
const file = (h: NativeHarness) => path.join(h.dir, "agents", "review.md")
const sessions = (h: NativeHarness) => h.daemon.store.listSessions({ roots: true, limit: 100, archived: true }).map((row) => row.sessionId)
async function send(h: Pick<NativeHarness, "client">, command: CommandInput) {
  const ack = await h.client.send(command)
  expect(ack).toMatchObject({ ok: true })
  if (!ack.ok) throw new Error(ack.error.message)
  return ack.result
}
const chat = async (h: NativeHarness, extra = {}) => SessionId.parse((await send(h, { ...open, ...extra }))?.sessionId)

test("a bot token needs a folder before any path or session lookup", () => {
  let calls = 0
  const root = "/srv/app"
  const refuse = (directory?: string) => botPeerRefusal({
    command: SessionCreate.parse({ type: "session.create", id: "cmd_0000000000000000", clientId: "cli_0000000000000000", directory }),
    root, canonical: (value) => { calls++; return value }, sessionDirectory: () => { throw new Error("unexpected session lookup") },
  })
  expect(refuse()).toMatch(/^\[BOT\]: .*folder/)
  expect(calls).toBe(0)
  expect(refuse(`${root}/work`)).toBeUndefined()
  expect(refuse("/srv/other")).toContain("outside")
})

test("bot and sync-run tokens cannot inherit even an allowed daemon default", async () => {
  const h = await start({ remote: true })
  for (const peer of [await h.peer({ botRoot: h.project }), await h.peer({ sync: true, run: true })]) {
    const before = sessions(h)
    expect(await peer.send({ type: "session.create" })).toMatchObject({ ok: false, error: { code: "forbidden", message: expect.stringContaining("folder") } })
    expect(sessions(h)).toEqual(before)
    expect(await peer.send({ type: "session.create", directory: h.project })).toMatchObject({ ok: true })
  }
})

test("a real session.create with no directory opens the saved folder only for new root chats", async () => {
  const h = await start()
  const directory = path.join(h.project, "work")
  mkdirSync(directory)
  put(file(h), `---\ndescription: Review\nmode: primary\nbot:\n  home:\n    directory: ${JSON.stringify(directory)}\n---\nReview.`)
  const first = await chat(h)
  expect(h.daemon.store.sessionDirectory(first)).toBe(directory)
  expect(h.daemon.store.sessionAgent(first)).toBe(save.name)
  expect(h.daemon.store.sessionDirectory(await chat(h, { directory: h.project }))).toBe(h.project)
  await send(h, { ...save, home: "" })
  expect(h.daemon.store.sessionDirectory(await chat(h))).toBe(h.project)
  expect(h.daemon.store.sessionDirectory(first)).toBe(directory)
  expect((await h.client.send({ ...open, directory: "" })).ok).toBe(false)
  expect((await h.client.send({ ...open, agent: "unknown" })).ok).toBe(false)
  await send(h, { ...save, home: remote })
  expect(await h.client.send(open)).toMatchObject({ ok: false, error: { message: expect.stringContaining("unavailable") } })
  await send(h, { type: "settings.set", patch: { experimental: { bots: false } } })
  expect(h.daemon.store.sessionDirectory(await chat(h))).toBe(h.project)
})

test("template and generated bots round-trip quoted paths and device ids through both reports and YAML", async () => {
  const h = await start({ complete: async () => JSON.stringify({ identifier: "review", whenToUse: "Review a change.", systemPrompt: "Review code." }) })
  for (const [name, home, generate] of [["plain", { directory: h.project }, false], ["review", remote, true]] as const) {
    const report = AgentCreateReport.parse(await send(h, { type: "bot.create", name, directory: h.project, description: "Review code.", home, generate }))
    expect(report.generation).toBe(generate ? "model" : "deterministic")
    expect(report.agent.bot?.home).toEqual(home)
    expect(parseAgentFile({ text: readFileSync(report.file, "utf8"), stem: name, file: report.file, source: "user" })).toMatchObject({ agent: { bot: { home } } })
    expect(BotListReport.parse(await send(h, { type: "bot.list" })).bots.find((bot) => bot.name === name)?.identity.home).toEqual(home)
  }
})

test("legacy bot and agent reports keep their strict identity while an old save preserves the home", async () => {
  const h = await start({ remote: true })
  const { displayName, team, shape, color, avatar, origin } = BotIdentity.shape
  const identity = z.strictObject({ displayName, team, shape, color, avatar, origin })
  const agent = AgentInfo.extend({ bot: identity.optional() })
  const legacyList = BotListReport.extend({
    bots: BotListReport.shape.bots.element.extend({ identity }).array(),
    external: BotListReport.shape.external.element.extend({ identity: identity.optional() }).array(),
  })
  await send(h, { ...save, create: true, home: remote })
  for (const client of [h.legacy, await h.peer()]) {
    expect(legacyList.parse(await send({ client }, { type: "bot.list", showModelFor: save.name })).bots).toHaveLength(1)
    AgentsReport.extend({ agents: agent.array() }).parse(await send({ client }, { type: "agents.list", directory: h.project }))
  }
  AgentCreateReport.extend({ agent }).parse(await send({ client: h.legacy }, save))
  expect(readFileSync(file(h), "utf8")).toContain(remote.deviceId)
  const list = await send(h, { type: "bot.list" })
  expect(legacyList.safeParse(list).success).toBe(false)
  expect(BotListReport.parse(list).bots[0]?.identity.home).toEqual(remote)
})

test("old saves serialize with assignments; copies, replacement and repeated removal are independent", async () => {
  const h = await start()
  await send(h, { ...save, create: true, team: "Apps", permission: "ask", home: remote })
  const copy = AgentCreateReport.parse(await send(h, { type: "bot.duplicate", name: save.name, newName: "copy" }))
  expect(copy.agent.bot?.home).toEqual(remote)
  await send(h, { ...save, name: "copy", home: { directory: h.project } })
  expect(readFileSync(copy.file, "utf8")).not.toContain("deviceId")
  const home = { directory: "x".repeat(4096), deviceId: "A".repeat(64) }
  await Promise.all([send(h, { ...save, home }), send(h, save)])
  expect(AgentCreateReport.parse(await send(h, save)).agent).toMatchObject({ bot: { home, team: "Apps", origin: "mendcode" }, permission: "ask" })
  const before = readFileSync(file(h), "utf8")
  for (const bad of [null, {}, { deviceId: "a" }, { directory: "" }, { directory: " " }, { directory: "x\0" }, { directory: "x", key: true }, { ...home, directory: home.directory + "x" }, { ...home, deviceId: "" }, { ...home, deviceId: home.deviceId + "A" }]) {
    expect((await Reflect.apply(h.client.send, h.client, [{ ...save, home: bad }])).ok).toBe(false)
  }
  expect((await h.client.send({ ...save, create: true })).ok).toBe(false)
  expect(await h.client.send({ type: "bot.file", name: save.name, text: before.replace("    directory:", "    bad:") })).toMatchObject({ ok: false, error: { message: expect.stringContaining("bot.home") } })
  expect(readFileSync(file(h), "utf8")).toBe(before)
  await send(h, { ...save, home: "" })
  await send(h, { ...save, home: "" })
  expect(readFileSync(file(h), "utf8")).not.toMatch(/home:|deviceId:/)
})

test("a missing, non-directory or inaccessible local home never consumes a spare chat", async () => {
  const h = await start()
  const directory = path.join(h.project, "work")
  mkdirSync(directory)
  await send(h, { ...save, create: true, home: { directory, deviceId: deviceId(h.dir).id } })
  await send(h, { type: "session.create", directory, reuseEmpty: true })
  const before = sessions(h)
  const refused = async () => {
    expect(await h.client.send({ ...open, reuseEmpty: true })).toMatchObject({ ok: false, error: { code: "invalid_command", message: expect.stringContaining("folder") } })
    expect(sessions(h)).toEqual(before)
  }
  rmSync(directory, { recursive: true })
  await refused()
  put(directory, "file")
  await refused()
  rmSync(directory)
  mkdirSync(directory)
  if (process.getuid?.() !== 0) {
    chmodSync(directory, 0)
    try { await refused() } finally { chmodSync(directory, 0o700) }
  }
  expect(h.daemon.store.sessionDirectory(await chat(h))).toBe(directory)
})

test("a model may edit local homes but cannot introduce remote ones through any bot writer", async () => {
  let calls = 0
  const h = await start({ complete: async () => { calls++; return "" } })
  const model = createClient({ socketPath: h.daemon.socketPath, name: "agent", capabilities: [AGENT_CALLER_CAPABILITY, "bot-home"] })
  await model.connect()
  try {
    const create = { type: "bot.create", directory: h.project, name: "other", description: "Review.", generate: true, home: remote } as const
    expect(await model.send(create)).toMatchObject({ ok: false, error: { code: "forbidden" } })
    expect(calls).toBe(0)
    expect(await model.send({ ...save, create: true, home: remote })).toMatchObject({ ok: false, error: { code: "forbidden" } })
    expect(existsSync(file(h))).toBe(false)
    expect((await model.send({ ...save, create: true, home: { directory: h.project } })).ok).toBe(true)
    expect(await model.send({ ...save, home: remote })).toMatchObject({ ok: false, error: { code: "forbidden" } })
    await send(h, { ...save, home: remote })
    expect(await model.send(save)).toMatchObject({ ok: true, result: { agent: { bot: { home: remote } } } })
    const text = readFileSync(file(h), "utf8")
    expect(await model.send({ type: "bot.file", name: save.name, text: text.replace("/srv/app", "/srv/other") })).toMatchObject({ ok: false, error: { code: "forbidden" } })
    expect(await model.send({ type: "bot.duplicate", name: save.name, newName: "copy" })).toMatchObject({ ok: false, error: { code: "forbidden" } })
    expect(readFileSync(file(h), "utf8")).toBe(text)
  } finally { model.close() }
})

async function pair(hub: NativeHarness, limited = false, pathMap?: { from: string; to: string }[]) {
  const dir = path.join(hub.dir, limited ? "limited" : "device")
  const token = remoteTokens(hub.dir).create({ name: limited ? "limited" : "device", ...(limited ? { sync: true, run: true } : {}) }).token
  const tokenFile = path.join(dir, "remote", "hub.sync-token")
  put(tokenFile, token)
  chmodSync(tokenFile, 0o600)
  put(path.join(dir, "remotes.json"), JSON.stringify({ remotes: { hub: { connect: `127.0.0.1:${hub.daemon.remotePort}` } } }))
  put(path.join(dir, "sync.json"), JSON.stringify({ remote: "hub", tokenFile, pathMap }))
  const device = await start({ dir })
  await send(device, { ...save, create: true, home: { directory: "work", deviceId: deviceId(hub.dir).id } })
  return device
}

test("only a person forwards a named bot through an explicit hub, a mirror folder or a saved device", async () => {
  const hub = await start({ remote: true })
  const directory = path.join(hub.project, "work")
  mkdirSync(directory)
  await send(hub, { ...save, create: true, home: remote })
  const mapped = path.join(hub.dir, "missing")
  const device = await pair(hub, false, [{ from: mapped, to: directory }])
  const seed = await chat(device)
  expect(device.daemon.store.sessionDirectory(seed)).toBe(mapped)
  const model = createClient({ socketPath: device.daemon.socketPath, name: "agent", capabilities: [AGENT_CALLER_CAPABILITY] })
  await model.connect()
  try {
    const before = sessions(hub)
    const local = sessions(device)
    const requests: CommandInput[] = [{ ...open, directory, hub: true }, { ...open, directory: mapped }, open, { ...open, directory, expectedDeviceId: deviceId(hub.dir).id }]
    for (const command of requests) expect(await model.send(command)).toMatchObject({ ok: false, error: { code: "forbidden" } })
    expect(sessions(hub)).toEqual(before)
    expect(sessions(device)).toEqual(local)
    for (const extra of [{ directory, hub: true }, { directory: mapped }, {}]) {
      const id = await chat(device, extra)
      expect(hub.daemon.store.sessionDirectory(id)).toBe(directory)
      expect(hub.daemon.store.sessionAgent(id)).toBe(save.name)
    }
    const unnamed = await send({ client: model }, { type: "session.create", directory: mapped })
    expect(hub.daemon.store.sessionDirectory(SessionId.parse(unnamed?.sessionId))).toBe(directory)
    const select: CommandInput = { type: "session.agent.set", sessionId: seed, agent: save.name }
    for (const client of [device.legacy, device.client]) {
      const report = AgentsReport.parse(await send({ client }, select))
      const bot = report.agents.find((entry) => entry.name === save.name)?.bot
      expect(bot?.home).toEqual(client === device.legacy ? undefined : remote)
    }
  } finally { model.close() }
}, 20_000)

test("a link that ends while the bot's folder is asked for says the device is offline", async () => {
  const hub = await start({ remote: true })
  mkdirSync(path.join(hub.project, "work"))
  await send(hub, { ...save, create: true })
  const original = clients.createClient
  let creates = 0
  const factory = spyOn(clients, "createClient").mockImplementation((options) => {
    const client = original(options)
    if (options.name !== "sync") return client
    const send = client.send.bind(client)
    client.send = async (command) => {
      if (command.type === "session.create") creates++
      // What a request gets when it leaves before the device has noticed the close.
      return command.type === "session.dirs" ? { ok: false, error: { code: "internal", message: "[CLIENT]: connection closed" } } : send(command)
    }
    return client
  })
  try {
    const device = await pair(hub)
    expect(await device.client.send(open)).toMatchObject({ ok: false, error: { message: "hub is offline" } })
    expect(creates).toBe(0)
    expect(sessions(hub)).toEqual([])
  } finally { factory.mockRestore() }
})

test("a lost remote creation reply never retries or opens a local substitute", async () => {
  const hub = await start({ remote: true })
  mkdirSync(path.join(hub.project, "work"))
  await send(hub, { ...save, create: true })
  const original = clients.createClient
  let attempts = 0
  const factory = spyOn(clients, "createClient").mockImplementation((options) => {
    const client = original(options)
    if (options.name !== "sync") return client
    const send = client.send.bind(client)
    client.send = async (command) => {
      if (command.type !== "session.create") return send(command)
      attempts++
      await send(command)
      throw new Error("connection closed")
    }
    return client
  })
  try {
    const device = await pair(hub)
    const model = createClient({ socketPath: device.daemon.socketPath, name: "agent", capabilities: [AGENT_CALLER_CAPABILITY] })
    await model.connect()
    try { expect(await model.send(open)).toMatchObject({ ok: false, error: { code: "forbidden" } }) } finally { model.close() }
    expect(attempts).toBe(0)
    expect(await device.client.send(open)).toMatchObject({ ok: false, error: { code: "forbidden", message: expect.stringContaining("may have been created") } })
    expect(attempts).toBe(1)
    expect(sessions(hub)).toHaveLength(1)
    expect(sessions(device)).toEqual([])
  } finally { factory.mockRestore() }
})

test("a device without the chosen bot runs no other agent of that name", async () => {
  const hub = await start({ remote: true })
  mkdirSync(path.join(hub.project, "work"))
  put(path.join(hub.dir, "agents", `${save.name}.md`), "---\ndescription: Plain agent\nmode: primary\n---\nReview.\n")
  const device = await pair(hub)
  expect(await device.client.send(open)).toMatchObject({ ok: false, error: { message: expect.stringContaining("no bot named") } })
  rmSync(path.join(hub.dir, "agents"), { recursive: true, force: true })
  expect(await device.client.send(open)).toMatchObject({ ok: false })
  expect(sessions(hub)).toEqual([])
  expect(sessions(device)).toEqual([])
})

test("only the intended full-access hub opens the chat, even after a rename", async () => {
  const hub = await start({ remote: true })
  const directory = path.join(hub.project, "work")
  mkdirSync(directory)
  await send(hub, { ...save, create: true })
  const device = await pair(hub)
  const identity = deviceId(hub.dir)
  const status: CommandInput = { type: "sync.control", input: { action: "status", botHome: true } }
  expect(await send(device, status)).toMatchObject({ remote: "hub", deviceId: identity.id, connected: true })
  for (const label of ["office", "renamed"]) {
    put(devicePath(hub.dir), JSON.stringify({ ...identity, label }))
    const id = await chat(device)
    expect(hub.daemon.store.sessionDirectory(id)).toBe(directory)
    expect(hub.daemon.store.sessionAgent(id)).toBe(save.name)
  }
  const limited = await pair(hub, true)
  expect(await send(limited, status)).not.toHaveProperty("deviceId")
  const before = sessions(hub)
  const local = sessions(device)
  const run = remoteTokens(hub.dir).create({ name: "runner", sync: true, run: true })
  const peer = createClient({ name: "runner", remote: { hostname: "127.0.0.1", port: hub.daemon.remotePort!, token: run.token } })
  await peer.connect()
  try {
    expect(await peer.send({ ...open, directory, expectedDeviceId: identity.id })).toMatchObject({ ok: false, error: { code: "forbidden", message: expect.stringContaining("agent") } })
  } finally { peer.close() }
  expect(await limited.client.send(open)).toMatchObject({ ok: false, error: { code: "forbidden" } })
  expect(sessions(limited)).toEqual([])
  put(devicePath(hub.dir), JSON.stringify({ ...identity, label: "renamed", id: "different" }))
  expect(await device.client.send(open)).toMatchObject({ ok: false, error: { message: "hub is offline" } })
  put(devicePath(hub.dir), JSON.stringify(identity))
  rmSync(directory, { recursive: true })
  expect(await device.client.send(open)).toMatchObject({ ok: false, error: { message: expect.stringContaining("folder") } })
  expect(sessions(hub)).toEqual(before)
  expect(sessions(device)).toEqual(local)
  await hub.daemon.stop()
  expect(await device.client.send(open)).toMatchObject({ ok: false, error: { message: "hub is offline" } })
  expect(sessions(device)).toEqual(local)
}, 20_000)

test("a project agent with the bot's name in its usual folder never answers for it", async () => {
  const h = await start()
  const directory = path.join(h.project, "work")
  mkdirSync(directory)
  await send(h, { ...save, create: true, home: { directory } })
  put(path.join(directory, ".mendcode", "agents", "review.md"), "---\ndescription: The project's own\nmode: primary\n---\nOther rules.")
  await send(h, { type: "settings.set", patch: { trustedToolDirs: [directory] } })
  const before = sessions(h)
  expect(await h.client.send(open)).toMatchObject({ ok: false, error: { message: expect.stringContaining("another agent") } })
  expect(sessions(h)).toEqual(before)
})

test("with bots off the reports carry no usual folder, so a client keeps its own", async () => {
  const h = await start()
  await send(h, { ...save, create: true, home: { directory: h.project } })
  await send(h, { type: "settings.set", patch: { experimental: { bots: false } } })
  const report = AgentsReport.parse(await send(h, { type: "agents.list", directory: h.project }))
  expect(report.agents.find((agent) => agent.name === save.name)?.bot?.home).toBeUndefined()
})
