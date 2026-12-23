import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BotListReport } from "@mendcode/protocol"
import { connectorAgents, lazyHermesConnector, offerConnectorAgents } from "../src/bot-connector-agents"
import { hermesConnector } from "../src/bot-hermes"
import { cloudGet, cloudLink, hermesRoot } from "../src/bot-hermes-cloud"
import { listBots } from "../src/bot-service"

const LINK_TOKEN = "vdt_fake-device-token-for-tests"
const temps: string[] = []
const servers: Array<{ stop(force?: boolean): void }> = []
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true)
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true })
  offerConnectorAgents("hermes-", {})
})

type Cloud = { down?: number | undefined; office?: boolean; working: Record<string, { title?: string; since?: number; reason?: string }>; profiles: string[]; seen: string[]; token?: string; noChats?: boolean }

/** A cloud account of Hermes: its bots, its office and the chats of each, behind the device token. */
function fakeCloud(over: Partial<Cloud> = {}, active = true) {
  const cloud: Cloud = { office: true, working: {}, profiles: ["default", "ada", "kai"], seen: [], ...over }
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const url = new URL(request.url)
      cloud.seen.push(url.pathname + url.search)
      if (cloud.down) return new Response("down", { status: cloud.down })
      if (request.headers.get("authorization") !== `Bearer ${cloud.token ?? LINK_TOKEN}`) return new Response("no", { status: 401 })
      if (url.pathname === "/api/profiles") return Response.json({ profiles: cloud.profiles.map((name) => ({ name, display_name: name === "ada" ? "Ada" : name, model: "gpt-x" })) })
      if (url.pathname === "/api/plugins/company/chats/waiting") return cloud.office ? Response.json({ bots: cloud.working }) : new Response("no", { status: 404 })
      if (url.pathname === "/api/sessions" && cloud.noChats) return new Response("no", { status: 500 })
      if (url.pathname === "/api/sessions") return Response.json({ sessions: [{ id: `${url.searchParams.get("profile")}-1`, title: "Cloud chat", started_at: 1000, last_active: 2000, is_active: active }] })
      if (url.pathname === "/api/sessions/ada-1/messages") return Response.json({ messages: [{ role: "user", content: "How is it going?", timestamp: 1000 }, { role: "assistant", content: "Almost done", timestamp: 1001 }] })
      return new Response("not found", { status: 404 })
    },
  })
  servers.push(server)
  return Object.assign(cloud, { url: `http://127.0.0.1:${server.port}` })
}

/** A home whose Hermes folder carries the link to that account and, on disk, the profiles named. */
function linkedHome(url: string, local: string[] = []) {
  const home = mkdtempSync(join(tmpdir(), "bot-cloud-"))
  temps.push(home)
  const root = join(home, ".hermes")
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, "cloud-link.json"), JSON.stringify({ url, device_id: "dev_1", device_token: LINK_TOKEN }), { mode: 0o600 })
  for (const name of local) mkdirSync(join(root, "profiles", name), { recursive: true })
  return { home, root }
}
const connect = (home: string, root: string, now: () => number = Date.now, extra: Partial<Parameters<typeof hermesConnector>[0] & object> = {}) =>
  hermesConnector({ env: { HOME: home, MENDCODE_HERMES_HOME: root }, run: async () => "", now, ...extra })

describe("a Hermes linked to a cloud account", () => {
  for (const active of [false, true]) test(`una delegación pendiente no sustituye el estado del chat: ${active}`, async () => {
    const cloud = fakeCloud({ working: { ada: { title: "Pending", reason: "delegated", since: 1000 }, kai: { title: "Running", reason: "task", since: 1000 } } }, active)
    const { home, root } = linkedHome(cloud.url, [])
    const bots = await connect(home, root).list({ fresh: true })
    const ada = bots.find(bot => bot.id === "ada")!
    expect(ada.state).toBe(active ? "working" : "idle")
    expect(ada.doing).toBeUndefined()
    expect(Boolean(ada.activity?.length)).toBe(active)
    expect(bots.find(bot => bot.id === "kai")).toMatchObject({ state: "working", doing: { title: "Running" } })
  })
  test("lists the account's bots with who works, on what and since when, and tells them from the ones only on this disk", async () => {
    const cloud = fakeCloud({ working: { ada: { title: "Invoices of May", since: 1500 } } })
    const { home, root } = linkedHome(cloud.url, ["ada", "onlyhere"])
    const bots = await connect(home, root).list({ fresh: true })
    const ada = bots.find((bot) => bot.id === "ada")!
    expect(ada).toMatchObject({ name: "Ada", state: "working", place: "cloud", doing: { title: "Invoices of May", since: 1_500_000 }, activity: [{ id: "ada-1", title: "Cloud chat" }] })
    // The office says who works: a chat that moved a moment ago does not make its bot a working one.
    expect(bots.find((bot) => bot.id === "kai")).toMatchObject({ state: "idle", place: "cloud" })
    expect(bots.find((bot) => bot.id === "kai")!.activity).toBeUndefined()
    expect(bots.filter((bot) => bot.id === "ada")).toHaveLength(1)
    expect(bots.find((bot) => bot.id === "onlyhere")).toMatchObject({ place: "local" })
    expect(BotListReport.safeParse({ bots: [], external: bots, problems: [] }).success).toBe(true)
    expect(JSON.stringify([bots, connectorAgents()])).not.toContain(LINK_TOKEN)
  })

  test("an agent the user set up for a bot is another way to that bot, and its chats are the bot's", async () => {
    const cloud = fakeCloud({ profiles: ["ada", "kai"] })
    const { home, root } = linkedHome(cloud.url)
    const agents = () => ({ "my-ada": { command: "ssh", args: ["box", "docker exec -i app hermes -p ada acp"] }, "my-adam": { command: "other", args: ["acp"] }, "here-kai": { command: "/opt/bin/hermes", args: ["--profile", "kai", "acp"] }, plain: { command: "hermes", args: ["-p", "kai", "chat"] } })
    const connector = connect(home, root, Date.now, { agents })
    const bots = await connector.list({ fresh: true })
    expect(Object.fromEntries(bots.map((bot) => [bot.id, bot.also]))).toEqual({ default: undefined, ada: ["acp:my-ada"], kai: ["acp:here-kai"] })
    const chat = (sessionId: string, model: string) => ({ sessionId, title: "By hand", directory: "/work", state: "idle", status: "idle", queued: 0, updatedAt: 5, createdAt: 1, model: { model } })
    const all = [chat("ses_000000000000000A", "acp:my-ada/openai:x"), chat("ses_000000000000000B", "acp:my-adam")]
    const report = await listBots({ dir: home, agents: () => ({ directory: home, agents: [], problems: [] }), sessions: () => [], sessionsOfModel: (model: string) => all.filter((session) => session.model.model.startsWith(model)), connectors: () => [connector] } as never, {} as never)
    expect(report.external.find((bot) => bot.id === "ada")!.projects?.flatMap((project) => project.sessions.map((session) => session.sessionId as string))).toEqual(["ses_000000000000000A"])
    expect(report.external.find((bot) => bot.id === "ada")!.projects![0]!.sessions[0]).toMatchObject({ byHand: true })
    expect(report.external.find((bot) => bot.id === "kai")!.projects ?? []).toEqual([])
    expect(BotListReport.safeParse(report).success).toBe(true)
  })

  test("an agent that runs on another machine, or with another Hermes folder, is not this computer's bot of that name", async () => {
    const { home, root } = linkedHome("http://127.0.0.1:1", ["ada", "kai"])
    rmSync(join(root, "cloud-link.json"))
    const agents = () => ({ "far-ada": { command: "ssh", args: ["box", "hermes -p ada acp"] }, "other-kai": { command: "hermes", args: ["-p", "kai", "acp"], env: { HERMES_HOME: "/somewhere/else" } }, "same-kai": { command: "hermes", args: ["-p", "kai", "acp"], env: { HERMES_HOME: join(root, "profiles", "kai") } } })
    const bots = await connect(home, root, Date.now, { agents }).list({ fresh: true })
    expect(Object.fromEntries(bots.map((bot) => [bot.id, bot.also]))).toEqual({ default: undefined, ada: undefined, kai: ["acp:same-kai"] })
  })

  test("another account on the same server shows nothing of the one before", async () => {
    const cloud = fakeCloud({ working: { ada: { title: "Invoices" } } })
    const { home, root } = linkedHome(cloud.url)
    const connector = connect(home, root)
    expect((await connector.list({ fresh: true })).find((bot) => bot.id === "ada")!.activity).toHaveLength(1)
    while (connector.pending?.()) await Bun.sleep(5)
    Object.assign(cloud, { token: "vdt_other-fake-token", noChats: true, working: {} })
    writeFileSync(join(root, "cloud-link.json"), JSON.stringify({ url: cloud.url, device_token: cloud.token }), { mode: 0o600 })
    const ada = (await connector.list({ fresh: true, bot: "ada" })).find((bot) => bot.id === "ada")!
    expect([ada.activity, ada.recent]).toEqual([undefined, undefined])
  })

  test("a fresh list asked while a plain one runs still asks the account", async () => {
    const cloud = fakeCloud()
    const { home, root } = linkedHome(cloud.url)
    let clock = 10_000_000
    const connector = connect(home, root, () => clock)
    await connector.list({ fresh: true })
    while (connector.pending?.()) await Bun.sleep(5)
    clock += 60_000
    cloud.seen.length = 0
    await connector.list()
    await connector.list({ fresh: true, bot: "kai" })
    expect(cloud.seen.some((path) => path.startsWith("/api/sessions?profile=kai"))).toBe(true)
  })

  test("a chat with a cloud bot runs in the cloud", async () => {
    const cloud = fakeCloud()
    const { home, root } = linkedHome(cloud.url)
    await connect(home, root).list({ fresh: true })
    expect(connectorAgents()["hermes-ada"]).toMatchObject({ args: ["-p", "ada", "acp"], env: { HERMES_HOME: root, HERMES_ACP_CLOUD_PROFILE: "ada" } })
  })

  test("without an answer every bot is offline, never idle, and the reason names no token", async () => {
    const cloud = fakeCloud({ working: { ada: { title: "Invoices" } } })
    const { home, root } = linkedHome(cloud.url)
    let clock = 10_000_000
    const connector = connect(home, root, () => clock)
    await connector.list({ fresh: true })
    cloud.down = 503
    clock += 60_000
    const context = { dir: home, agents: () => ({ directory: home, agents: [], problems: [] }), sessions: () => [], connectors: () => [connector] }
    const report = await listBots(context, { fresh: true })
    expect(report.external).toHaveLength(3)
    expect(report.external.every((bot) => bot.stale === true && bot.state === "idle" && !bot.doing && !bot.activity)).toBe(true)
    expect(report.problems[0]).toMatchObject({ file: "connector:hermes" })
    expect(JSON.stringify(report)).not.toContain(LINK_TOKEN)
    cloud.down = undefined
    clock += 60_000
    expect((await listBots(context, { fresh: true })).external.find((bot) => bot.id === "ada")).toMatchObject({ state: "working" })
  })

  test("the copies on this disk do not claim to be idle while the account has never answered", async () => {
    const cloud = fakeCloud({ down: 503 })
    const { home, root } = linkedHome(cloud.url, ["ada"])
    const bots = await connect(home, root).list({ fresh: true })
    expect(bots.find((bot) => bot.id === "ada")).toMatchObject({ stale: true })
  })

  test("an account with no office counts the running chats instead", async () => {
    const cloud = fakeCloud({ office: false })
    const { home, root } = linkedHome(cloud.url)
    expect((await connect(home, root).list({ fresh: true })).find((bot) => bot.id === "ada")).toMatchObject({ state: "working", activity: [{ id: "ada-1" }] })
  })

  test("a list that is asked again and again leaves the account alone until its answer is old, and then says a newer one is coming", async () => {
    const cloud = fakeCloud()
    const { home, root } = linkedHome(cloud.url)
    let clock = 10_000_000
    const connector = connect(home, root, () => clock)
    await connector.list({ fresh: true })
    while (connector.pending?.()) await Bun.sleep(5)
    const asked = cloud.seen.length
    for (let at = 0; at < 4; at++) { clock += 60_000; await connector.list(); await Bun.sleep(10) }
    expect(cloud.seen.length).toBe(asked)
    clock += 60_000
    await connector.list()
    expect(connector.pending?.()).toBe(true)
    while (connector.pending?.()) await Bun.sleep(5)
    expect(cloud.seen.length).toBeGreaterThan(asked)
  })

  test("a cloud bot's chat is read from the account, also through the stub the daemon holds", async () => {
    const cloud = fakeCloud()
    const { home, root } = linkedHome(cloud.url)
    const connector = connect(home, root)
    await connector.list({ fresh: true })
    expect((await connector.session!({ bot: "ada", session: "ada-1" })).messages.map((message) => [message.role, message.text])).toEqual([["user", "How is it going?"], ["assistant", "Almost done"]])
    expect(typeof lazyHermesConnector({ env: {} } as never).session).toBe("function")
  })

  test("an address the user set is the Hermes they want: the link is not followed", async () => {
    const cloud = fakeCloud()
    const { home, root } = linkedHome(cloud.url)
    const connector = hermesConnector({ env: { HOME: home, MENDCODE_HERMES_HOME: root, MENDCODE_HERMES_URL: "http://127.0.0.1:9" }, run: async () => "" })
    await expect(connector.list()).rejects.toThrow("does not answer at http://127.0.0.1:9")
    expect(cloud.seen).toEqual([])
  })
})

describe("the link itself", () => {
  test("only https, or http to this machine, with a device token", async () => {
    const write = (link: unknown) => { const { root } = linkedHome("http://127.0.0.1:1"); writeFileSync(join(root, "cloud-link.json"), typeof link === "string" ? link : JSON.stringify(link)); return cloudLink(root) }
    expect(await write({ url: "https://office.example/", device_token: LINK_TOKEN })).toEqual({ url: "https://office.example", token: LINK_TOKEN })
    for (const bad of [{ url: "http://office.example", device_token: LINK_TOKEN }, { url: "https://a:b@office.example", device_token: LINK_TOKEN }, { url: "https://office.example", device_token: "other" }, { url: 1 }, "not json"]) expect(await write(bad)).toBeUndefined()
    expect(hermesRoot("/h/.hermes/profiles/ada")).toBe("/h/.hermes")
  })

  test("a redirect is refused, so the token never reaches another address", async () => {
    let reached = false
    const other = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => { reached = true; return Response.json({}) } })
    const first = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.redirect(`http://127.0.0.1:${other.port}/`, 302) })
    servers.push(other, first)
    await expect(cloudGet(fetch, { url: `http://127.0.0.1:${first.port}`, token: LINK_TOKEN }, "/api/profiles")).rejects.toThrow("does not answer")
    expect(reached).toBe(false)
  })
})
