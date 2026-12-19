import { afterEach, describe, expect, test } from "bun:test"
import type { CommandInput, CommandReply } from "@mendcode/client"
import { parsePortsCommand, portsText } from "../src/view/ports"
import { SLASH_COMMANDS } from "../src/view/commands"
import { appHarness, cleanTemps, conversation, ids, tempDir } from "./session-ui-harness"

afterEach(cleanTemps)

const press = (col: number, row: number) => `\x1b[<0;${col + 1};${row + 1}M`
const release = (col: number, row: number) => `\x1b[<0;${col + 1};${row + 1}m`

/** A chat the hub `vps` runs (or one of this machine's), on a fake daemon that answers the `ports` actions the way the real one does. */
function chat(options: { hub: boolean }) {
  const forwards: Array<{ hubPort: number; localPort: number }> = []
  const h = appHarness({ dataDir: tempDir(), directory: "/repo", width: 100, height: 30, reply: (command: CommandInput) => {
    if (command.type === "session.list") return { ok: true, result: { sessions: [{ sessionId: h.sessionId, directory: "/repo", title: "Chat", createdAt: 1, updatedAt: 2, ...(options.hub ? { hub: "vps" } : {}) }] } } as CommandReply
    if (command.type === "sync.control") {
      const input = (command as unknown as { input: { op: string; port?: number } }).input
      if (input.op === "open") { forwards.push({ hubPort: input.port!, localPort: 6000 + input.port! % 1000 }); return { ok: true, result: { hub: "vps", hubPort: input.port, localPort: 6000 + input.port! % 1000, reused: false } } as CommandReply }
      if (input.op === "close") { const closed = forwards.length; forwards.length = 0; return { ok: true, result: { closed } } as CommandReply }
      return { ok: true, result: { hub: "vps", named: [{ port: 5173, ...(forwards[0] ? { localPort: forwards[0].localPort } : {}) }], forwards } } as CommandReply
    }
    return undefined
  } })
  h.app.applySettings({ onboarded: true })
  h.app.onConnection("connected")
  conversation(h.sessionId, h.app.onEvent).exchange("start the app", "The dev server is up at http://localhost:5173/ now.")
  h.app.render()
  return h
}
const controls = (h: ReturnType<typeof chat>) => h.sentOf("sync.control").map((command) => (command as unknown as { input: Record<string, unknown> }).input)
async function clickLink(h: ReturnType<typeof chat>) {
  h.app.render()
  const row = h.text().findIndex((line) => line.includes("http://localhost:5173/"))
  expect(row).toBeGreaterThanOrEqual(0)
  const col = h.text()[row]!.indexOf("localhost")
  await h.app.onKey(press(col, row))
  await h.app.onKey(release(col, row))
  await Bun.sleep(30)
}

describe("/ports", () => {
  test("is a command, with a summary the help shows", () => {
    expect(SLASH_COMMANDS.find((command) => command.name === "ports")?.summary).toMatch(/forward/i)
  })

  test("is read as list, open and close, with a port, an address or nothing", () => {
    expect(parsePortsCommand("/ports")).toEqual({ op: "list" })
    expect(parsePortsCommand("/ports open 5173")).toEqual({ op: "open", port: 5173 })
    expect(parsePortsCommand("/ports open localhost:3000")).toEqual({ op: "open", port: 3000 })
    expect(parsePortsCommand("/ports open http://127.0.0.1:8080/x")).toEqual({ op: "open", port: 8080 })
    expect(parsePortsCommand("/ports close")).toEqual({ op: "close" })
    expect(parsePortsCommand("/ports close 5173")).toEqual({ op: "close", port: 5173 })
    expect(parsePortsCommand("/ports open")).toEqual({ op: "usage" })
    expect(parsePortsCommand("/ports open 70000")).toEqual({ op: "usage" })
    expect(parsePortsCommand("/ports bogus")).toEqual({ op: "usage" })
    expect(parsePortsCommand("/portsfoo")).toBeUndefined()
  })

  test("lists what the chat names, what is forwarded, and a forward the chat no longer names", () => {
    const text = portsText({ hub: "vps", named: [{ port: 5173, localPort: 5173 }, { port: 3000 }], forwards: [{ hubPort: 5173, localPort: 5173, connections: 0 }, { hubPort: 9000, localPort: 9001, connections: 1 }] })
    expect(text).toContain("5173 -> localhost:5173")
    expect(text).toContain("3000  on vps, not forwarded")
    expect(text).toContain("9000 -> localhost:9001")
    expect(portsText({ hub: "vps", named: [], forwards: [] })).toContain("no loopback address")
  })

  test("in a chat of this machine says there is nothing to forward and asks the daemon nothing", async () => {
    const h = chat({ hub: false })
    await h.type("/ports\r")
    await Bun.sleep(30)
    expect(controls(h)).toEqual([])
    h.app.render()
    expect(h.text().join("\n")).toContain("this chat runs on this machine")
  })

  test("in a hub chat lists, opens and closes through the daemon", async () => {
    const h = chat({ hub: true })
    await h.type("/ports\r")
    await Bun.sleep(30)
    h.app.render()
    expect(controls(h)).toEqual([{ action: "ports", op: "list", sessionId: h.sessionId }])
    expect(h.text().join("\n")).toContain("5173")
    await h.type("/ports open 5173\r")
    await Bun.sleep(30)
    expect(controls(h).at(-1)).toEqual({ action: "ports", op: "open", sessionId: h.sessionId, port: 5173 })
    await h.type("/ports close\r")
    await Bun.sleep(30)
    expect(controls(h).at(-1)).toEqual({ action: "ports", op: "close", sessionId: h.sessionId })
  })
})

describe("a click on a loopback link", () => {
  test("in a hub chat forwards the port first and opens the address of the forward here", async () => {
    const h = chat({ hub: true })
    await clickLink(h)
    expect(controls(h)).toEqual([{ action: "ports", op: "open", sessionId: h.sessionId, port: 5173 }])
    expect((h.sentOf("url.open") as unknown as Array<{ url: string }>).map((command) => command.url)).toEqual(["http://localhost:6173/"])
  })

  test("in a chat of this machine opens the address as it is, with nothing forwarded", async () => {
    const h = chat({ hub: false })
    await clickLink(h)
    expect(controls(h)).toEqual([])
    expect((h.sentOf("url.open") as unknown as Array<{ url: string }>).map((command) => command.url)).toEqual(["http://localhost:5173/"])
  })

  test("a refused forward is said and nothing is opened", async () => {
    const h = appHarness({ dataDir: tempDir(), directory: "/repo", width: 100, height: 30, reply: (command: CommandInput) => {
      if (command.type === "session.list") return { ok: true, result: { sessions: [{ sessionId: h.sessionId, directory: "/repo", title: "Chat", createdAt: 1, updatedAt: 2, hub: "vps" }] } } as CommandReply
      if (command.type === "sync.control") return { ok: false, error: { code: "forbidden", message: "[SYNC]: forwarding a port needs a token made with `remote token create --sync --run`" } } as CommandReply
      return undefined
    } })
    h.app.applySettings({ onboarded: true })
    h.app.onConnection("connected")
    conversation(h.sessionId, h.app.onEvent).exchange("start the app", "It runs at http://localhost:5173/ now.")
    await clickLink(h as never)
    expect(h.sentOf("url.open")).toEqual([])
    h.app.render()
    expect(h.text().join("\n")).toContain("not forwarded")
  })
})

describe("leaving a chat", () => {
  test("ends the forwards this terminal opened there, and asks the daemon nothing for a chat that opened none", async () => {
    const { forwardedChats, leaveChat } = await import("../src/ui/app/ports-lazy")
    const sent: unknown[] = []
    const ctx = { state: { sessions: [], paletteSessions: [], sessionId: "ses_a" }, input: { send: async (command: unknown) => { sent.push(command); return { ok: true, result: { closed: 1 } } } }, say() {}, fail() {}, requestFrame() {} } as never
    leaveChat(ctx, "ses_never")
    await Bun.sleep(20)
    expect(sent).toEqual([])
    forwardedChats.add("ses_a")
    leaveChat(ctx, "ses_a")
    await Bun.sleep(30)
    expect(sent).toEqual([{ type: "sync.control", input: { action: "ports", op: "close", sessionId: "ses_a" } }])
    expect(forwardedChats.has("ses_a")).toBe(false)
  })
})

test("a link whose port opens after the chat was left: the forward is closed for that chat and no browser opens", async () => {
  let answer!: (reply: CommandReply) => void
  const other = ids("session")
  const h = appHarness({ dataDir: tempDir(), directory: "/repo", width: 100, height: 30, tuiControl: true, reply: (command: CommandInput) => {
    if (command.type === "session.list") return { ok: true, result: { sessions: [{ sessionId: h.sessionId, directory: "/repo", title: "Chat", createdAt: 1, updatedAt: 2, hub: "vps" }, { sessionId: other, directory: "/repo", title: "Other", createdAt: 1, updatedAt: 1 }] } } as CommandReply
    if (command.type === "session.get") return { ok: true, result: { session: { sessionId: command.sessionId, directory: "/repo", title: "Other", createdAt: 1, updatedAt: 1 }, entries: [] } } as unknown as CommandReply
    if (command.type !== "sync.control") return undefined
    if ((command as unknown as { input: { op: string } }).input.op === "open") return new Promise<CommandReply>((resolve) => { answer = resolve }) as never
    return { ok: true, result: { closed: 1 } } as CommandReply
  }, events: { loadWindow: async () => ({ ok: true, window: { events: [], firstSeq: 0, lastSeq: 0, sessionLastSeq: 0, more: false } }) as never } })
  h.app.applySettings({ onboarded: true })
  await h.app.start()
  h.app.onConnection("connected")
  conversation(h.sessionId, h.app.onEvent).exchange("start the app", "The dev server is up at http://localhost:5173/ now.")
  void clickLink(h as never)
  await Bun.sleep(40)
  expect(controls(h as never).at(-1)).toMatchObject({ op: "open", sessionId: h.sessionId, port: 5173 })
  const first = h.sessionId
  await h.app.onGlobal({ type: "tui.control.request", directory: "/repo", requestID: ids("command"), request: { path: "/tui/publish", body: { type: "tui.session.select", properties: { sessionID: other } } }, gseq: 0, at: 1 } as never)
  await Bun.sleep(40)
  answer({ ok: true, result: { hub: "vps", hubPort: 5173, localPort: 5173, reused: false } } as CommandReply)
  await Bun.sleep(40)
  expect(controls(h as never).at(-1)).toEqual({ action: "ports", op: "close", sessionId: first, port: 5173 })
  expect(h.sentOf("url.open")).toEqual([])
})
