import { afterAll, describe, expect, test } from "bun:test"
import type { SessionEvent, SessionId, SessionSummary } from "@mendcode/protocol"
import type { CommandReply, WindowReply } from "@mendcode/client"
import { appHarness, cleanTemps, conversation, ids, NOW } from "./session-ui-harness"

afterAll(cleanTemps)

const directory = "/work/app"

function chatLog(title: string) {
  const sessionId = ids("session")
  const events: SessionEvent[] = []
  conversation(sessionId, (event) => events.push(event)).exchange(`${title} question`, `${title} answer\n\n\`\`\`mermaid\ngraph TD; A-->B\n\`\`\``)
  return { sessionId, title, events }
}

async function terminal(reply: (command: { type: string; sessionId?: string }) => CommandReply | Promise<CommandReply> | undefined = () => undefined) {
  const [a, b] = [chatLog("alpha"), chatLog("beta")]
  const chats = [a, b]
  const sessions = () => chats.map((chat) => ({ sessionId: chat.sessionId, title: chat.title, directory, createdAt: NOW, updatedAt: NOW, lastSeq: chat.events.at(-1)!.seq, state: "idle" })) as unknown as SessionSummary[]
  const drafts = new Map<string, string>()
  const h = appHarness({
    width: 140, height: 36, mode: "balanced", directory, tuiControl: true, sessionId: a.sessionId,
    reply: (command) => {
      const own = reply(command as never)
      if (own) return own as never
      if (command.type === "session.list") return { ok: true, result: { sessions: sessions() } }
      if (command.type === "session.get") return { ok: true, result: { session: sessions().find((entry) => entry.sessionId === command.sessionId), entries: [] } }
      if (command.type === "draft.set") { drafts.set(command.sessionId, command.text); return { ok: true, result: {} } }
      if (command.type === "draft.get") return { ok: true, result: { draft: { text: drafts.get(command.sessionId) ?? "" } } }
      if (command.type === "changes.query") return { ok: true, result: { files: [], additions: 0, deletions: 0 } }
      if (command.type === "git.init") return { ok: true, result: { plan: { directory, branch: "main", files: [], commands: [] } } }
      if (command.type === "profiles.search") return { ok: true, result: { entries: [], sources: [], issues: [] } }
      if (command.type === "packages.list" || command.type === "profiles.list") return { ok: true, result: { packages: [] } }
      return undefined
    },
    events: {
      loadWindow: async (id) => {
        const { events } = chats.find((chat) => chat.sessionId === id)!
        const last = events.at(-1)!.seq
        return { ok: true, window: { events, firstSeq: events[0]!.seq, lastSeq: last, sessionLastSeq: last, more: false } } as WindowReply
      },
    },
  })
  h.app.applySettings({ onboarded: true, reducedMotion: true, tier: "full" })
  await h.app.start()
  await Bun.sleep(20)
  const screen = () => h.frames.at(-1)!.map((line) => line.map((span) => span.text).join("").slice(36).trimEnd()).join("\n")
  const switchTo = async (target: { sessionId: SessionId }, wait = 60) => {
    await h.app.onGlobal({ type: "tui.control.request", directory, requestID: ids("command"), request: { path: "/tui/publish", body: { type: "tui.session.select", properties: { sessionID: target.sessionId } } }, gseq: 0, at: NOW } as never)
    await Bun.sleep(wait)
  }
  const press = async (...keys: string[]) => { for (const key of keys) await h.app.onKey(key); await Bun.sleep(40) }
  const command = async (text: string) => { await press(...text, "\r"); await Bun.sleep(40) }
  const inChat = (title: string) => screen().includes(`${title} answer`)
  return { a, b, screen, switchTo, press, command, inChat, sent: h.sent }
}

/** Each opens its page from the chat with nothing selected. */
const PAGES = ["/help", "/settings", "/customize", "/keymap", "/terminal-setup", "/tier", "/diagram", "/usage", "/memory", "/context", "/secrets", "/changes", "/git commit", "/git pr", "/storage", "/agents", "/agents commands",
  "/tasks", "/mcps", "/acp", "/tools", "/profiles", "/marketplace", "/loops", "/workflows", "/status", "/extensions", "/hooks", "/providers", "/permissions", "/skills", "/history", "/tree", "/messages", "/export", "/queue",
  "/compaction", "/prompt-mode", "/theme", "/agent", "/model all", "/model search", "/variants", "/pet", "/worktrees", "/warp", "/ide", "/tsm", "/mflow", "/console", "/share", "/compound", "/ai-config", "/release-channel", "/stash", "/drafts"]

describe("a page waits with its chat", () => {
  for (const page of PAGES) {
    test(`${page} is on screen again after another chat, and the other chat shows its own messages`, async () => {
      const { a, b, screen, switchTo, command, inChat } = await terminal()
      await command(page)
      expect(inChat("alpha")).toBe(false)
      const before = screen()
      await switchTo(b)
      expect(inChat("beta")).toBe(true)
      await switchTo(a)
      expect(inChat("alpha")).toBe(false)
      expect(screen().split("\n").slice(0, 6)).toEqual(before.split("\n").slice(0, 6))
    })
  }
})

test("settings come back on the row they were left on", async () => {
  const { a, b, screen, switchTo, press, command } = await terminal()
  await command("/settings")
  const first = screen()
  await press("\x1b[B", "\x1b[B", "\x1b[B")
  const before = screen()
  expect(before).not.toBe(first)
  await switchTo(b)
  await switchTo(a)
  expect(screen()).toBe(before)
})

test("usage comes back on its tab, read again for it", async () => {
  const { a, b, screen, switchTo, press, command, sent } = await terminal()
  await command("/usage")
  await press("\t")
  const before = screen()
  const asked = sent.length
  await switchTo(b)
  await switchTo(a)
  expect(screen()).toBe(before)
  expect(sent.length).toBeGreaterThan(asked)
})

test("a page closed with esc stays closed, and each chat has its own page", async () => {
  const { a, b, screen, switchTo, press, command, inChat } = await terminal()
  await command("/help")
  const help = screen()
  await switchTo(b)
  await command("/context")
  const context = screen()
  await switchTo(a)
  expect(screen()).toBe(help)
  await switchTo(b)
  expect(screen().split("\n").slice(0, 4)).toEqual(context.split("\n").slice(0, 4))
  await press("\x1b")
  expect(inChat("beta")).toBe(true)
  await switchTo(a)
  await switchTo(b)
  expect(inChat("beta")).toBe(true)
})

test("a page still on its way when the chat is left again is there the next time, and one closed while it read is not", async () => {
  let wait = 0
  const { a, b, switchTo, press, command, inChat } = await terminal((sent) => sent.type === "context.get" || sent.type === "context.report" || sent.type === "session.context" ? Bun.sleep(wait).then(() => ({ ok: false, error: { code: "x", message: "slow" } }) as never) : undefined)
  await command("/context")
  wait = 300
  await switchTo(b)
  await switchTo(a, 5)
  await switchTo(b)
  await switchTo(a)
  expect(inChat("alpha")).toBe(false)
  await press("\x1b")
  expect(inChat("alpha")).toBe(true)
  await switchTo(b)
  await switchTo(a)
  expect(inChat("alpha")).toBe(true)
})

test("a page still reading when its chat is left never opens over the next chat", async () => {
  let wait = 0
  const { a, b, switchTo, command, inChat, screen } = await terminal((sent) => sent.type === "git.status" ? Bun.sleep(wait).then(() => ({ ok: true, result: { branch: "main", dirty: 0 } }) as never) : undefined)
  await command("/git commit")
  expect(inChat("alpha")).toBe(false)
  await switchTo(b)
  wait = 80
  await switchTo(a, 5)
  await switchTo(b, 200)
  expect(inChat("beta")).toBe(true)
  // It still waits with its own chat, and a page opened by hand opens as always.
  await switchTo(a, 200)
  expect(inChat("alpha")).toBe(false)
  await switchTo(b)
  await command("/git commit")
  await Bun.sleep(120)
  expect(inChat("beta")).toBe(false)
  expect(screen()).toContain("ommit")
})

test("the memory page comes back with the memories of the place chosen on it", async () => {
  const asked: string[] = []
  const entry = (text: string) => ({ memoryId: ids("memory"), scope: "user", text, category: "", status: "saved", source: "user", createdAt: NOW, updatedAt: NOW })
  const { a, b, screen, switchTo, press, command } = await terminal((sent) => {
    if (sent.type === "memory.list" || sent.type === "memory.browse") asked.push(sent.type)
    if (sent.type === "memory.list") return { ok: true, result: { memories: [entry("of this project")] } } as never
    if (sent.type === "memory.browse") return { ok: true, result: { memories: [entry("of the place chosen")] } } as never
    return undefined
  })
  await command("/memory")
  await press("w", "\x1b[B", "\r", "2")
  expect(screen()).toContain("of the place chosen")
  await switchTo(b)
  await switchTo(a, 120)
  expect(asked.at(-1)).toBe("memory.browse")
  expect(screen()).toContain("of the place chosen")
  expect(screen()).not.toContain("of this project")
})

test("what was typed in the prompt is still there behind the page", async () => {
  const { a, b, screen, switchTo, press, command } = await terminal()
  await command("/help")
  await switchTo(b)
  await press(..."half a thought")
  await switchTo(a)
  await press("\x1b")
  await switchTo(b)
  expect(screen()).toContain("half a thought")
})

test("the environment page, which shows values, does not come back", async () => {
  const { a, b, switchTo, command, inChat } = await terminal()
  await command("/env")
  await switchTo(b)
  await switchTo(a)
  expect(inChat("alpha")).toBe(true)
})

test("/profiles left while it installs comes back to its list, not to an install that shows as running for ever", async () => {
  const { a, b, screen, switchTo, press, command } = await terminal((command) => command.type === "profiles.install" ? new Promise<CommandReply>(() => undefined) : undefined)
  await command("/profiles install ./somewhere")
  await press("\r")
  expect(screen()).toContain("installing…")
  await switchTo(b)
  await switchTo(a)
  expect(screen()).toContain("Profiles")
  expect(screen()).not.toContain("installing…")
})
