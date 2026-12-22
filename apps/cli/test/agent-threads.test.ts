import { afterEach, expect, test } from "bun:test"
import type { SessionEvent } from "@mendcode/protocol"
import { appHarness, cleanTemps, conversation, ids, tempDir } from "./session-ui-harness"
import { DEFAULT_TUI_PROFILE, writeTuiProfile } from "../src/view/tui-profile"
import { textWidth } from "../src/view/wrap"

afterEach(cleanTemps)

/** A session whose engine reports two sub-agents of its own (the shape packages/engine-claude emits for Claude Code's Agent tool). */
async function chat(shells: Array<Record<string, unknown>> = [], width = 110) {
  const dataDir = tempDir()
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE })
  const h = appHarness({
    dataDir, width, height: 34,
    reply: (command) => {
      if (command.type === "session.get") return { ok: true, result: { session: { sessionId: command.sessionId, directory: "/work" } } } as never
      if (command.type === "session.children") return { ok: true, result: { sessions: [] } } as never
      if (command.type === "task.list") return { ok: true, result: { tasks: [] } } as never
      if (command.type === "background.list") return { ok: true, result: { tasks: shells.map((shell) => ({ sessionId: h.sessionId, ...shell })) } } as never
      if (command.type === "user.submit") return { ok: true, result: { queueId: "queue_thread" } } as never
      if (command.type === "queue.remove") return { ok: true } as never
      return undefined
    },
  })
  h.app.applySettings({ onboarded: true })
  const talk = conversation(h.sessionId, h.app.onEvent)
  talk.emit({ type: "turn.started", turnId: "turn_1", queueId: "queue_1" })
  const call = (itemId: string, description: string) => talk.emit({ type: "item.started", turnId: "turn_1", itemId, kind: "tool_call", meta: { tool: `agent ${description}`, subagent: true, agent: "general-purpose", background: false } })
  const child = (parent: string, itemId: string, kind: "tool_call" | "user_message" | "agent_message", meta: Record<string, string | number | boolean> = {}) => talk.emit({ type: "item.started", turnId: "turn_1", itemId, kind, meta: { ...meta, agentParent: parent } })
  call("item_a", "Read a.txt")
  call("item_b", "Read b.txt")
  child("item_a", "item_a_prompt", "user_message")
  talk.emit({ type: "item.completed", itemId: "item_a_prompt", status: "ok", text: "Locate the file named a.txt and report it." })
  child("item_a", "item_a_tool", "tool_call", { tool: "read /work/a.txt" })
  child("item_b", "item_b_prompt", "user_message")
  talk.emit({ type: "item.completed", itemId: "item_b_prompt", status: "ok", text: "Second brief: report b.txt." })
  child("item_b", "item_b_tool", "tool_call", { tool: "$ find /work -name b.txt" })
  h.app.render()
  return { h, talk, child }
}

const screen = (h: Awaited<ReturnType<typeof chat>>["h"]) => h.text().join("\n")

test("an engine's own sub-agents are in the Agents strip with what each does now, and their steps stay out of the conversation", async () => {
  const { h } = await chat()
  const text = screen(h)
  expect(text).toMatch(/├ Read a\.txt\s+await\s+read \/work\/a\.txt · 1 tool/)
  expect(text).toMatch(/└ Read b\.txt\s+await\s+\$ find \/work -name b\.txt · 1 tool/)
  // Under each call, one line says what its sub-agent is doing; the sub-agent's prompt and tools are not rows of the chat.
  expect(text).toMatch(/↳ read \/work\/a\.txt · 1 tool/)
  expect(text).not.toContain("Locate the file named a.txt")
})

test("a sub-agent that has not taken a step yet opens on its empty thread, which fills as it starts working", async () => {
  const { h, talk } = await chat()
  // A third sub-agent whose call has started and that has reported nothing of its own yet.
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: "item_new", kind: "tool_call", meta: { tool: "agent Contracts", subagent: true, agent: "general-purpose", background: false } })
  h.app.render()
  await h.type("\x18\x1b[B")
  h.app.render()
  expect(screen(h)).toContain("1 of 3")
  await h.type("\x1b[C")
  h.app.render()
  await h.type("\x1b[C")
  h.app.render()
  expect(screen(h)).toContain("3 of 3 · ←→ · ↑ back")
  expect(screen(h)).not.toContain("no longer running")
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: "item_new_tool", kind: "tool_call", meta: { tool: "read /work/contracts.ts", agentParent: "item_new" } })
  h.app.render()
  expect(screen(h)).toContain("read /work/contracts.ts")
})

test("ctrl+x down opens the sub-agent at work in the chat's place; right changes sibling; up returns to the conversation where it was", async () => {
  const { h, talk } = await chat()
  await h.type("\x18\x1b[B")
  h.app.render()
  let text = screen(h)
  expect(text).toContain("1 of 2 · ←→ · ↑ back")
  expect(text).toContain("Locate the file named a.txt and report it.")
  expect(text).toContain("read /work/a.txt")
  expect(text).not.toContain("Second brief")
  // What the sub-agent does next shows while its thread is open; the session's events still reach the session.
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: "item_a_tool2", kind: "tool_call", meta: { tool: "$ wc -c /work/a.txt", agentParent: "item_a" } })
  h.app.render()
  expect(screen(h)).toContain("wc -c /work/a.txt")
  await h.type("\x1b[C")
  h.app.render()
  text = screen(h)
  expect(text).toContain("Second brief: report b.txt.")
  expect(text).not.toContain("Locate the file named a.txt")
  await h.type("\x1b[A")
  h.app.render()
  text = screen(h)
  expect(text).not.toContain("↑ back")
  expect(text).toMatch(/↳ \$ wc -c \/work\/a\.txt · 2 tools/)
})

test("an open background sub-agent moves after its parent's turn ended: its model in the head, its own working row, its thinking", async () => {
  const { h, talk, child } = await chat()
  child("item_a", "item_a_think", "agent_message", { agentModel: "claude-sonnet-5-5-20260901" })
  talk.emit({ type: "item.completed", itemId: "item_a_think", status: "ok", text: "Checking the size next." })
  await h.type("\x18\x1b[B")
  h.app.render()
  const text = screen(h)
  expect(text).toMatch(/general-purpose · claude-sonnet-5-5 · await/)
  expect(text).toContain("Checking the size next.")
  // Its own working row says what it does now, by kind, and its step; the call's title is on its card.
  expect(text).toMatch(/Reading… .*\(step 2 · /)
})

test("with the left list shown, left in an open sub-agent's thread changes sibling instead of entering the list", async () => {
  const { h } = await chat([], 150)
  expect(screen(h)).toContain("Sessions")
  await h.type("\x18\x1b[B")
  await h.type("\x1b[C")
  h.app.render()
  expect(screen(h)).toContain("Second brief: report b.txt.")
  await h.type("\x1b[D")
  h.app.render()
  const text = screen(h)
  expect(text).toContain("Locate the file named a.txt and report it.")
  expect(text).toContain("← focus")
})

test("a sub-agent that ended says what it took under its call and is no longer listed as at work", async () => {
  const { h, talk, child } = await chat()
  talk.emit({ type: "item.completed", itemId: "item_a_tool", status: "ok", text: "hello" })
  child("item_a", "item_a_end", "agent_message")
  talk.emit({ type: "item.completed", itemId: "item_a_end", status: "ok", text: "The file says hello.", meta: { agentParent: "item_a", agentEnd: true, toolCalls: 1, tokens: 33_406, durationMs: 9163 } })
  talk.emit({ type: "item.completed", itemId: "item_a", status: "ok", text: "The file says hello." })
  h.app.render()
  expect(screen(h)).toMatch(/└ 1 tool · .*33k tokens/)
  // It is no longer at work: the strip counts and lists the one that is.
  expect(screen(h)).toMatch(/Agents\s+1 running/)
  expect(screen(h)).toMatch(/└ Read b\.txt\s+await/)
  expect(screen(h)).not.toMatch(/[├└] Read a\.txt\s+await\s+read/)
})

test("a background sub-agent sent a message after it ended works again in its open thread; an end that repeats its last text leaves no empty bullet", async () => {
  const dataDir = tempDir()
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE })
  const h = appHarness({
    dataDir, width: 110, height: 34,
    reply: (command) => {
      if (command.type === "session.get") return { ok: true, result: { session: { sessionId: command.sessionId, directory: "/work" } } } as never
      if (command.type === "session.children" || command.type === "task.list") return { ok: true, result: { sessions: [], tasks: [] } } as never
      if (command.type === "background.list") return { ok: true, result: { tasks: [] } } as never
      return undefined
    },
  })
  h.app.applySettings({ onboarded: true })
  const talk = conversation(h.sessionId, h.app.onEvent)
  const child = (itemId: string, kind: "tool_call" | "agent_message", meta: Record<string, string> = {}) => talk.emit({ type: "item.started", turnId: "turn_1", itemId, kind, meta: { ...meta, agentParent: "item_bg" } })
  talk.emit({ type: "turn.started", turnId: "turn_1", queueId: "queue_1" })
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: "item_bg", kind: "tool_call", meta: { tool: "agent Finish the report", subagent: true, agent: "general-purpose", background: true } })
  talk.emit({ type: "item.completed", itemId: "item_bg", status: "ok", text: "running in the background" })
  child("item_bg_text", "agent_message")
  talk.emit({ type: "item.completed", itemId: "item_bg_text", status: "ok", text: "Report regenerated." })
  await h.type("\x18\x1b[B")
  child("item_bg_end", "agent_message")
  talk.emit({ type: "item.completed", itemId: "item_bg_end", status: "ok", text: "", meta: { agentParent: "item_bg", agentEnd: true, toolCalls: 3, tokens: 1_000, durationMs: 100 } })
  h.app.render()
  expect(screen(h)).toMatch(/Finish the report.*\n.*· done/)
  expect(screen(h)).not.toMatch(/^\s*[│ ]*\s*•\s*[│ ]*$/m)
  // The coordinator's message starts it again: the thread is at work, not done.
  child("item_bg_again", "tool_call", { tool: "read /work/report.py" })
  h.app.render()
  expect(screen(h)).not.toMatch(/Finish the report.*\n.*· done/)
  expect(screen(h)).toMatch(/Finish the report.*\n.*· read \/work\/report\.py/)
})

test("a click on a sub-agent's row of the strip opens it", async () => {
  const { h } = await chat()
  const rows = h.text()
  const row = rows.findIndex((text) => /└ Read b\.txt\s+await/.test(text))
  const col = rows[row]!.indexOf("Read b.txt") + 3
  await h.type(`\x1b[<0;${col + 1};${row + 1}M\x1b[<0;${col + 1};${row + 1}m`)
  h.app.render()
  expect(screen(h)).toContain("2 of 2 · ←→ · ↑ back")
  expect(screen(h)).toContain("Second brief: report b.txt.")
})

test("a click on a sub-agent's call in the chat opens it: a thread of the session, or the child session its result names", async () => {
  const { h, talk } = await chat()
  const at = (pattern: RegExp) => { const rows = h.text(); const row = rows.findIndex((text) => pattern.test(text)); return { row, col: rows[row]!.search(pattern) + 4 } }
  const click = async ({ row, col }: { row: number; col: number }) => h.type(`\x1b[<0;${col + 1};${row + 1}M\x1b[<0;${col + 1};${row + 1}m`)
  await click(at(/agent Read a\.txt/))
  h.app.render()
  expect(screen(h)).toContain("Locate the file named a.txt and report it.")
  await h.type("\x1b[A")
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: "item_task", kind: "tool_call", meta: { tool: "task: Write a story" } })
  talk.emit({ type: "item.completed", itemId: "item_task", status: "ok", text: "task_id: ses_child\nstate: completed\nOnce.", meta: { taskId: "ses_child", state: "completed" } })
  h.app.render()
  await click(at(/Task Write a story/))
  expect(h.sent.some((command) => "sessionId" in command && command.sessionId === "ses_child")).toBe(true)
})

test("each sub-agent has a colour of its own, the same on its card and on its strip row", async () => {
  const { subagentColor } = await import("../src/view/agent-color")
  expect(subagentColor("Read a.txt")).toBe(subagentColor("Read  a.txt "))
  expect(new Set(["Read a.txt", "Read b.txt", "Write a story", "Review the diff", "Rank the feed"].map(subagentColor)).size).toBeGreaterThan(2)
})

test("the full tier says what each sub-agent runs on, on its strip row and its card; the smaller tiers do not", async () => {
  const run = { model: "gpt-6-luna", provider: "openai", engine: "native", effort: "low", fast: true }
  const draw = async (tier: "full" | "balanced") => {
    const dataDir = tempDir()
    writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE })
    const h = appHarness({
      dataDir, width: 170, height: 30,
      reply: (command) => {
        if (command.type === "task.list") return { ok: true, result: { tasks: [{ taskId: "ses_child", parentId: command.sessionId, rootId: command.sessionId, depth: 1, generation: 1, description: "Write a story", agent: "general", background: false, state: "running", result: "", createdAt: Date.now(), updatedAt: Date.now(), run }] } } as never
        return undefined
      },
    })
    h.app.applySettings({ onboarded: true, tier })
    const talk = conversation(h.sessionId, h.app.onEvent)
    talk.emit({ type: "turn.started", turnId: "turn_1", queueId: "queue_1" })
    talk.emit({ type: "item.started", turnId: "turn_1", itemId: "item_task", kind: "tool_call", meta: { tool: "task: Write a story" } })
    h.app.render()
    await h.type("")
    h.app.render()
    // The card's row is not one run of grey: the description, the model, the engine, the effort, fast and the state each have a colour.
    if (tier === "full") {
      const card = h.frames.at(-1)!.find((row) => row.map((span) => span.text).join("").includes("Task Write a story"))!
      const tones = new Set(card.filter((span) => span.text.trim() && !/^[·\s]+$/.test(span.text)).map((span) => span.fg))
      expect(tones.size).toBeGreaterThanOrEqual(5)
    }
    return h.text().join("\n")
  }
  const full = await draw("full")
  expect(full).toMatch(/[├└] Write a story\s+await\s+thinking.*\n.*│? +GPT-6-Luna · openai · native · low · fast/)
  expect(full).toMatch(/Task Write a story.*openai · native · low · fast/)
  const balanced = await draw("balanced")
  expect(balanced).toMatch(/[├└] Write a story\s+await/)
  expect(balanced).not.toContain("native · low")
})

test("an engine's sub-agent row shows the model its call asked for from the start, then its own; never the parent session's model", async () => {
  const dataDir = tempDir()
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE })
  const h = appHarness({
    dataDir, width: 170, height: 30,
    reply: (command) => {
      if (command.type === "models.list") return { ok: true, result: { engine: "claude", selectable: true, models: [], defaults: { model: "claude-opus-5-5" }, effective: { model: "claude-opus-5-5" }, roles: {} } } as never
      if (command.type === "task.list") return { ok: true, result: { tasks: [] } } as never
      return undefined
    },
  })
  h.app.applySettings({ onboarded: true, tier: "full" })
  await h.type("")
  const talk = conversation(h.sessionId, h.app.onEvent)
  talk.emit({ type: "turn.started", turnId: "turn_1", queueId: "queue_1" })
  // The shape packages/engine-claude sends for `Agent({ model: "haiku" })` and for a call that names no model.
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: "item_haiku", kind: "tool_call", meta: { tool: "agent Read part 1", subagent: true, agent: "general-purpose", model: "claude-haiku", background: false } })
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: "item_plain", kind: "tool_call", meta: { tool: "agent Read part 2", subagent: true, agent: "general-purpose", background: false } })
  // The session's own model is on the footer; the strip, from its head to the prompt's rule, never says it.
  const strip = () => {
    h.app.render()
    const rows = h.text()
    const head = rows.findIndex((row) => /Agents\s+2 running/.test(row))
    return rows.slice(head, rows.findIndex((row, index) => index > head && row.includes("───"))).join("\n")
  }
  expect(strip()).toMatch(/Read part 1[^\n]*\n[^\n]*Haiku · claude[^\n]*\n[^\n]*Read part 2/)
  expect(strip()).not.toContain("Opus")
  // Its first message names the model it really runs on.
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: "item_haiku_think", kind: "reasoning", meta: { agentParent: "item_haiku", agentModel: "claude-haiku-5-5" } })
  expect(strip()).toMatch(/Read part 1[^\n]*\n[^\n]*Haiku 5\.5 · claude/)
  expect(strip()).not.toContain("Opus")
})

test("a background sub-agent stays in the strip after its turn, while the daemon still runs it, instead of turning into a plain background row", async () => {
  const dataDir = tempDir()
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE })
  let sessionId = ""
  let running = true
  const h = appHarness({
    dataDir, width: 110, height: 34,
    reply: (command) => {
      if (command.type === "session.get") return { ok: true, result: { session: { sessionId: command.sessionId, directory: "/work" } } } as never
      if (command.type === "session.children") return { ok: true, result: { sessions: [] } } as never
      if (command.type === "task.list") return { ok: true, result: { tasks: [] } } as never
      if (command.type === "background.list") return { ok: true, result: { tasks: running ? [{ id: "task_1", sessionId, command: "Survey the map", status: "running", kind: "agent", startedAt: Date.now() }] : [] } } as never
      return undefined
    },
  })
  sessionId = h.sessionId
  h.app.applySettings({ onboarded: true })
  const talk = conversation(h.sessionId, h.app.onEvent)
  talk.emit({ type: "turn.started", turnId: "turn_1", queueId: "queue_1" })
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: "item_bg", kind: "tool_call", meta: { tool: "agent Survey the map", subagent: true, agent: "general-purpose", background: true } })
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: "item_bg_tool", kind: "tool_call", meta: { tool: "$ ls /maps", agentParent: "item_bg" } })
  talk.emit({ type: "turn.completed", turnId: "turn_1" })
  talk.emit({ type: "turn.started", turnId: "turn_2", queueId: "queue_2" })
  await Bun.sleep(5)
  h.app.render()
  let text = screen(h)
  expect(text).toMatch(/Survey the map\s+async\s+\$ ls \/maps · 1 tool/)
  expect(text).not.toMatch(/◇ Survey the map\s+agent/)
  running = false
  talk.emit({ type: "turn.completed", turnId: "turn_2" })
  await Bun.sleep(5)
  h.app.render()
  text = screen(h)
  expect(text).not.toMatch(/Survey the map\s+async\s+\$ ls/)
})

test("a background sub-agent named only once its call ended still matches the daemon's background work and stays in the strip", async () => {
  const dataDir = tempDir()
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE })
  let sessionId = ""
  const h = appHarness({
    dataDir, width: 110, height: 34,
    reply: (command) => {
      if (command.type === "session.get") return { ok: true, result: { session: { sessionId: command.sessionId, directory: "/work" } } } as never
      if (command.type === "session.children") return { ok: true, result: { sessions: [] } } as never
      if (command.type === "task.list") return { ok: true, result: { tasks: [] } } as never
      if (command.type === "background.list") return { ok: true, result: { tasks: [{ id: "task_1", sessionId, command: "Survey the map", status: "running", kind: "agent", startedAt: Date.now() }] } } as never
      return undefined
    },
  })
  sessionId = h.sessionId
  h.app.applySettings({ onboarded: true })
  const talk = conversation(h.sessionId, h.app.onEvent)
  talk.emit({ type: "turn.started", turnId: "turn_1", queueId: "queue_1" })
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: "item_bg", kind: "tool_call", meta: { tool: "agent", subagent: true, background: false } })
  talk.emit({ type: "item.completed", turnId: "turn_1", itemId: "item_bg", status: "ok", text: "running in the background", meta: { tool: "agent Survey the map", subagent: true, agent: "general-purpose", background: true } })
  talk.emit({ type: "turn.completed", turnId: "turn_1" })
  await Bun.sleep(5)
  h.app.render()
  const text = screen(h)
  expect(text).toMatch(/Survey the map\s+async/)
  expect(text).not.toMatch(/◇ Survey the map\s+agent/)
})

test("an open sub-agent's thread has a header: its name, its place among its siblings and the keys, then what it is doing", async () => {
  const { h } = await chat()
  await h.type("\x18\x1b[B")
  h.app.render()
  const rows = h.text()
  const head = rows.findIndex((text) => text.includes("◆ Read a.txt"))
  expect(head).toBeGreaterThan(-1)
  expect(rows[head]).toContain("1 of 2 · ←→ · ↑ back")
  expect(rows[head + 1]).toMatch(/general-purpose · await · 1 tool · [^·]+ · read \/work\/a\.txt/)
  expect(rows[head + 2]).toMatch(/│\s+─{20,}\s*│$/)
})

test("with background commands listed under the sub-agents, a click on the first row still opens the first sub-agent, and a command's row opens /ps on it", async () => {
  const { h } = await chat([{ id: "bg_cmd", command: "bun test --watch", kind: "command", startedAt: Date.now() - 60_000, status: "running" }])
  h.app.onGlobal({ type: "session.background.changed", gseq: 9, at: Date.now(), sessionId: h.sessionId } as never)
  await Bun.sleep(5)
  h.app.render()
  const click = async (pattern: RegExp) => {
    const rows = h.text()
    const row = rows.findIndex((text) => pattern.test(text))
    expect(row).toBeGreaterThanOrEqual(0)
    const col = rows[row]!.search(pattern) + 4
    await h.type(`\x1b[<0;${col + 1};${row + 1}M\x1b[<0;${col + 1};${row + 1}m`)
    h.app.render()
  }
  expect(screen(h)).toMatch(/└ bun test --watch\s+cmd/)
  await click(/Read a\.txt\s+await/)
  expect(screen(h)).toContain("1 of 2 · ←→ · ↑ back")
  await h.type("\x1b[A")
  h.app.render()
  await click(/bun test --watch\s+cmd/)
  expect(screen(h)).toContain("bun test --watch")
  expect(screen(h)).toMatch(/background/i)
})

test("an engine's agent started above the history shown opens as a sub-agent thread, by click and by ctrl+x ↓, never as the command card", async () => {
  const dataDir = tempDir()
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE })
  const sessionId = ids("session")
  const log: SessionEvent[] = []
  const talk = conversation(sessionId, (event) => void log.push(event))
  talk.emit({ type: "turn.started", turnId: "turn_1", queueId: "queue_1" })
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: "item_bg", kind: "tool_call", meta: { tool: "agent Modo edificio con ascensor", subagent: true, agent: "general-purpose", background: false } })
  talk.emit({ type: "item.completed", turnId: "turn_1", itemId: "item_bg", status: "ok", text: "running in the background", meta: { tool: "agent Modo edificio con ascensor", subagent: true, agent: "general-purpose", background: true } })
  talk.emit({ type: "turn.completed", turnId: "turn_1" })
  const older = log.length
  // A long session afterwards: the chat opens on these, without the call; the agent keeps working meanwhile.
  for (let n = 1; n <= 40; n++) talk.exchange(`question ${n}`, `answer ${n}`)
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: "item_child", kind: "tool_call", meta: { tool: "read src/building.ts", agentParent: "item_bg" } })
  talk.emit({ type: "item.completed", turnId: "turn_1", itemId: "item_child", status: "ok", text: "ok", meta: { tool: "read src/building.ts" } })
  const page = (events: SessionEvent[], more: boolean) => ({ ok: true as const, window: { events, firstSeq: events[0]!.seq, lastSeq: events.at(-1)!.seq, sessionLastSeq: log.at(-1)!.seq, more } })
  const opened = async () => {
    const h = appHarness({
      dataDir, sessionId, width: 170, height: 34,
      events: { loadWindow: async () => page(log.slice(older), true), loadBefore: async () => page(log.slice(0, older), false) },
      reply: (command) => {
        if (command.type === "session.get") return { ok: true, result: { session: { sessionId: command.sessionId, directory: "/work" } } } as never
        if (command.type === "session.children") return { ok: true, result: { sessions: [] } } as never
        if (command.type === "task.list") return { ok: true, result: { tasks: [] } } as never
        if (command.type === "background.list") return { ok: true, result: { tasks: [{ id: "engine:a6f3", sessionId, command: "Modo edificio con ascensor", status: "running", kind: "agent", startedAt: Date.now() }] } } as never
        return undefined
      },
    })
    h.app.applySettings({ onboarded: true })
    await h.app.start()
    h.app.onGlobal({ type: "session.background.changed", gseq: 2, at: Date.now(), sessionId } as never)
    await Bun.sleep(5)
    h.app.render()
    return h
  }
  const byClick = await opened()
  await Bun.sleep(5)
  byClick.app.render()
  expect(byClick.text().find(line => line.includes("Modo edificio con ascensor"))).toContain("building.ts")
  const rows = byClick.text()
  const row = rows.findIndex((text) => /Modo edificio con ascensor\s+async/.test(text))
  expect(row).toBeGreaterThanOrEqual(0)
  const col = rows[row]!.search(/Modo edificio/) + 4
  await byClick.type(`\x1b[<0;${col + 1};${row + 1}M\x1b[<0;${col + 1};${row + 1}m`)
  await Bun.sleep(5)
  byClick.app.render()
  expect(screen(byClick)).toContain("╭─ sub-agent ")
  expect(screen(byClick)).toMatch(/◆ Modo edificio con ascensor/)
  expect(screen(byClick)).not.toMatch(/Background|\/ps/)
  const byKey = await opened()
  await byKey.type("\x18\x1b[B")
  await Bun.sleep(5)
  byKey.app.render()
  expect(screen(byKey)).toMatch(/◆ Modo edificio con ascensor/)
})

test("after the daemon restarts, a background sub-agent that ended with the old one leaves the strip: the list is asked again on reconnect", async () => {
  const dataDir = tempDir()
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE })
  let sessionId = ""
  let running = true
  const h = appHarness({
    dataDir, width: 110, height: 34,
    reply: (command) => {
      if (command.type === "session.get") return { ok: true, result: { session: { sessionId: command.sessionId, directory: "/work" } } } as never
      if (command.type === "task.list") return { ok: true, result: { tasks: [] } } as never
      if (command.type === "background.list") return { ok: true, result: { tasks: running ? [{ id: "task_1", sessionId, command: "Survey the map", status: "running", kind: "agent", startedAt: Date.now() }] : [] } } as never
      return undefined
    },
  })
  sessionId = h.sessionId
  h.app.applySettings({ onboarded: true })
  await Bun.sleep(5)
  h.app.render()
  expect(screen(h)).toMatch(/Survey the map\s+async/)
  // The daemon restarts: its new process runs nothing of the old one's, and sends no event about it.
  running = false
  await Bun.sleep(5)
  h.app.render()
  expect(screen(h)).toMatch(/Survey the map\s+async/)
  h.app.onConnection("reconnecting")
  h.app.onConnection("connected")
  await Bun.sleep(5)
  h.app.render()
  expect(screen(h)).not.toMatch(/Survey the map\s+async/)
})

test("a background sub-agent esc stopped stays in the strip as stopped by you until /relaunch asks the model to start it again", async () => {
  const dataDir = tempDir()
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE })
  const h = appHarness({
    dataDir, width: 110, height: 34,
    reply: (command) => {
      if (command.type === "session.get") return { ok: true, result: { session: { sessionId: command.sessionId, directory: "/work" } } } as never
      if (command.type === "session.children") return { ok: true, result: { sessions: [] } } as never
      if (command.type === "task.list") return { ok: true, result: { tasks: [] } } as never
      if (command.type === "background.list") return { ok: true, result: { tasks: [] } } as never
      if (command.type === "user.submit") return { ok: true, result: {} } as never
      return undefined
    },
  })
  h.app.applySettings({ onboarded: true })
  const talk = conversation(h.sessionId, h.app.onEvent)
  talk.emit({ type: "turn.started", turnId: "turn_1", queueId: "queue_1" })
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: "item_bg", kind: "tool_call", meta: { tool: "agent Re-verify comparison table", subagent: true, agent: "general-purpose", background: true } })
  talk.emit({ type: "item.completed", itemId: "item_bg", status: "ok", text: "running in the background" })
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: "item_bg_tool", kind: "tool_call", meta: { tool: "read /work/table.md", agentParent: "item_bg" } })
  talk.emit({ type: "item.completed", itemId: "item_bg_tool", status: "ok", meta: { agentParent: "item_bg" } })
  talk.emit({ type: "item.started", turnId: "turn_1", itemId: "item_bg_end", kind: "agent_message", meta: { agentParent: "item_bg" } })
  talk.emit({ type: "item.completed", itemId: "item_bg_end", status: "cancelled", text: "", meta: { agentParent: "item_bg", agentEnd: true, stoppedBy: "user" } })
  talk.emit({ type: "turn.cancelled", turnId: "turn_1", by: "user" })
  h.app.render()
  // An hour old by the harness clock, far past the moment an ended sub-agent's row normally stays.
  expect(screen(h)).toMatch(/Agents {2}1 stopped by you/)
  expect(screen(h)).toMatch(/└ Re-verify compar\S*\s+async\s+stopped by you · \/relaunch\s+5s/)
  await h.type("/relaunch\r")
  await Bun.sleep(5)
  const [submit] = h.sentOf("user.submit") as Array<{ text: string }>
  expect(submit?.text).toContain('- "Re-verify comparison table" (general-purpose, in the background): it had run 1 tool, the last one read /work/table.md')
  expect(submit?.text).toStartWith("Relaunch the sub-agent I stopped with esc.")
  h.app.render()
  expect(screen(h)).not.toContain("stopped by you")
})

test("a stopped sub-agent's row goes once a turn begun after the stop has ended; the turn the esc ended keeps it", async () => {
  const { h, talk, child } = await chat()
  child("item_a", "item_a_end", "agent_message")
  talk.emit({ type: "item.completed", itemId: "item_a_end", status: "cancelled", text: "", meta: { agentParent: "item_a", agentEnd: true, stoppedBy: "user" } })
  talk.emit({ type: "turn.cancelled", turnId: "turn_1", by: "user" })
  h.app.render()
  expect(screen(h)).toMatch(/Read a\.txt\s+await\s+stopped by you/)
  talk.emit({ type: "turn.started", turnId: "turn_2", queueId: "queue_2" })
  talk.emit({ type: "turn.completed", turnId: "turn_2" })
  h.app.render()
  expect(screen(h)).not.toContain("stopped by you")
})

test("an open sub-agent's thread has its own prompt and its own queue: the conversation's draft and queued messages wait, untouched, until it is back", async () => {
  const { h, talk } = await chat()
  talk.emit({ type: "queue.added", queueId: "queue_main", text: "queued in the conversation", attachments: [] })
  talk.emit({ type: "queue.changed", queue: [{ queueId: "queue_main", preview: "queued in the conversation", attachments: 0 }] })
  await h.type("main draft")
  await h.type("\x18\x1b[B")
  h.app.render()
  expect(screen(h)).toContain("1 of 2 · ←→ · ↑ back")
  expect(h.app.editor.text).toBe("")
  expect(screen(h)).not.toContain("queued in the conversation")
  // ↑ on the thread's empty prompt has nothing of its own queued: it returns to the conversation instead of taking its message.
  await h.type("\x1b[A")
  h.app.render()
  expect(h.sentOf("queue.remove")).toHaveLength(0)
  expect(h.app.editor.text).toBe("main draft")
  expect(screen(h)).toContain("queued in the conversation")
  // A message sent from the thread is queued in the thread's view; alt+↑ there takes only it back.
  await h.type("\x18\x1b[B")
  await h.type("from the thread\r")
  const sent = h.sentOf("user.submit").at(-1) as { text: string }
  expect(sent.text).toBe("from the thread")
  talk.emit({ type: "queue.added", queueId: "queue_thread", text: "from the thread", attachments: [] })
  talk.emit({ type: "queue.changed", queue: [{ queueId: "queue_main", preview: "queued in the conversation", attachments: 0 }, { queueId: "queue_thread", preview: "from the thread", attachments: 0 }] })
  h.app.render()
  expect(screen(h)).toContain("from the thread")
  expect(screen(h)).not.toContain("queued in the conversation")
  await h.type("\x1b[1;3A")
  expect(h.sentOf("queue.remove").map((command) => (command as { queueId: string }).queueId)).toEqual(["queue_thread"])
  expect(h.app.editor.text).toBe("from the thread")
  talk.emit({ type: "queue.changed", queue: [{ queueId: "queue_main", preview: "queued in the conversation", attachments: 0 }] })
  // The thread's text never becomes the session's saved draft; once its prompt is empty, ↑ returns to the conversation as it was left.
  expect(h.sentOf("draft.set").map((command) => (command as { text: string }).text)).not.toContain("from the thread")
  await h.type("\x7f".repeat("from the thread".length))
  await h.type("\x1b[A")
  h.app.render()
  expect(h.app.editor.text).toBe("main draft")
  expect(screen(h)).toContain("queued in the conversation")
})

test("an open sub-agent has a full border, the Agents strip stays under it with that agent marked", async () => {
  const { h, child } = await chat()
  child("item_a", "item_a_say", "agent_message", { agentModel: "claude-opus-5-5-20260901" })
  h.app.render()
  const closed = h.text()
  expect(closed.some((row) => row.includes("╭"))).toBe(false)
  await h.type("\x18\x1b[B")
  h.app.render()
  const all = h.text()
  const top = all.findIndex((row) => row.includes("╭─ sub-agent "))
  const bottom = all.findIndex((row) => row.includes("╰"))
  expect(top).toBeGreaterThanOrEqual(0)
  expect(bottom).toBeGreaterThan(top + 3)
  // The chat column is what follows the sidebar's rule; the border is that column's whole width.
  const left = all[top]!.indexOf("╭")
  const rows = all.map((row) => row.slice(left))
  expect(rows[top]!.endsWith("╮")).toBe(true)
  expect(rows[bottom]!.endsWith("╯")).toBe(true)
  // Every row between the corners has both sides, and nothing is wider than the screen.
  for (const row of rows.slice(top + 1, bottom)) {
    expect(row.startsWith("│")).toBe(true)
    expect(row.trimEnd().endsWith("│")).toBe(true)
  }
  expect(all.every((row) => textWidth(row) <= 110)).toBe(true)
  // The bottom panel is still there, with the open agent marked.
  const strip = rows.slice(bottom + 1).join("\n")
  expect(strip).toMatch(/├▸Read a\.txt\s+await/)
  expect(strip).toMatch(/└ Read b\.txt\s+await/)
  // The prompt below it is not inside the border.
  expect(rows.slice(bottom + 1).some((row) => row.includes("❭"))).toBe(true)
  await h.type("\x1b[A")
  h.app.render()
  expect(h.text().some((row) => row.includes("╭") || row.includes("╰"))).toBe(false)
})

test("an open sub-agent that has ended stays in the strip", async () => {
  const { h, talk, child } = await chat()
  await h.type("\x18\x1b[B")
  child("item_a", "item_a_end", "agent_message")
  talk.emit({ type: "item.completed", itemId: "item_a_end", status: "ok", text: "done", meta: { agentParent: "item_a", agentEnd: true, toolCalls: 1, tokens: 1_000, durationMs: 100 } })
  talk.emit({ type: "item.completed", itemId: "item_a", status: "ok", text: "done" })
  h.app.render()
  expect(screen(h)).toMatch(/▸Read a\.txt\s+await\s+done/)
})

test("an open sub-agent's thread whose start is loaded pages the session back no further and draws no 'earlier' label over its brief", async () => {
  const dataDir = tempDir()
  writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE })
  const sessionId = ids("session")
  const log: SessionEvent[] = []
  const talk = conversation(sessionId, (event) => void log.push(event))
  for (let n = 1; n <= 10; n++) talk.exchange(`old question ${n}`, `old answer ${n}`)
  const oldest = log.length
  talk.emit({ type: "turn.started", turnId: "turn_9", queueId: "queue_9" })
  talk.emit({ type: "item.started", turnId: "turn_9", itemId: "item_audit", kind: "tool_call", meta: { tool: "agent Audit the goal", subagent: true, agent: "general-purpose", background: false } })
  talk.emit({ type: "item.started", turnId: "turn_9", itemId: "item_brief", kind: "user_message", meta: { agentParent: "item_audit" } })
  talk.emit({ type: "item.completed", itemId: "item_brief", status: "ok", text: `You are a senior advisor auditing the goal. ${"Read the run log fully and say what is wrong. ".repeat(6)}` })
  for (let n = 1; n <= 30; n++) {
    talk.emit({ type: "item.started", turnId: "turn_9", itemId: `item_step_${n}`, kind: "tool_call", meta: { tool: `read src/file-${n}.ts`, agentParent: "item_audit" } })
    talk.emit({ type: "item.completed", turnId: "turn_9", itemId: `item_step_${n}`, status: "ok", text: "ok", meta: { tool: `read src/file-${n}.ts` } })
  }
  const windowFrom = log.length - 20
  const page = (events: SessionEvent[], more: boolean) => ({ ok: true as const, window: { events, firstSeq: events[0]!.seq, lastSeq: events.at(-1)!.seq, sessionLastSeq: log.at(-1)!.seq, more } })
  const before: number[] = []
  const h = appHarness({
    dataDir, sessionId, width: 110, height: 30,
    events: {
      loadWindow: async () => page(log.slice(windowFrom), true),
      // The thread's call and brief are one page back; the session's oldest exchanges another, and the log says more is older still.
      loadBefore: async (_id, seq) => {
        before.push(seq)
        if (seq > log[oldest]!.seq) return page(log.slice(oldest, windowFrom), true)
        if (seq > log[0]!.seq) return page(log.slice(0, oldest), true)
        return { ok: true as const, window: { events: [], firstSeq: seq, lastSeq: seq, sessionLastSeq: log.at(-1)!.seq, more: false } }
      },
    },
    reply: (command) => {
      if (command.type === "session.get") return { ok: true, result: { session: { sessionId: command.sessionId, directory: "/work" } } } as never
      if (command.type === "session.children" || command.type === "task.list") return { ok: true, result: { sessions: [], tasks: [] } } as never
      return undefined
    },
  })
  h.app.applySettings({ onboarded: true })
  await h.app.start()
  await Bun.sleep(5)
  await h.type("\x18\x1b[B")
  await Bun.sleep(5)
  h.app.render()
  expect(screen(h)).toContain("╭─ sub-agent ")
  const pagesToOpen = before.length
  // Up to the thread's top and on past it: the brief shows whole, and the session's oldest page is never asked for.
  for (let n = 0; n < 20; n++) { await h.type("\x1b[5~"); await Bun.sleep(1); h.app.render() }
  h.app.render()
  expect(before.length).toBe(pagesToOpen)
  expect(screen(h)).toContain("You are a senior advisor auditing the goal.")
  expect(screen(h)).not.toMatch(/↑ earlier|loading earlier/)
})

test("a background sub-agent whose engine process died says so under its call and in the strip, and is no longer at work", async () => {
  const { h, talk, child } = await chat()
  talk.emit({ type: "item.completed", itemId: "item_b_tool", status: "ok", text: "/work/b.txt" })
  child("item_b", "item_b_end", "agent_message")
  talk.emit({ type: "item.completed", itemId: "item_b_end", status: "interrupted", text: "", meta: { agentParent: "item_b", agentEnd: true, stoppedBy: "engine", endReason: "engine exited" } })
  talk.emit({ type: "item.completed", itemId: "item_b", status: "interrupted" })
  h.app.render()
  expect(screen(h)).toMatch(/└ interrupted · engine exited · 1 tool/)
  expect(screen(h)).toMatch(/Agents\s+1 running/)
  expect(screen(h)).not.toMatch(/[├└] Read b\.txt\s+await\s+\$ find/)
})
