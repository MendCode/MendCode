import { expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { createNativeEngine, memoryHistory } from "@mendcode/engine-native"
import { defineTool } from "@mendcode/tools"
import { z } from "zod"
import { callTool, scriptedProvider, stop, turn } from "../../engine-native/test/harness"
import { remoteTurnOptions } from "../src/remote-policy"

/**
 * Every tool MendCode defines, with the decision taken for a restricted turn (a peer's, a scripted run's): does it start work, and what
 * happens to the work it starts. A new tool that is not in the table fails this test, so adding a launcher means deciding here.
 *
 * - `inherits`: it starts sessions, and they hold the limits of the turn that started them (tests: peer-task-inherit, peer-launchers).
 * - `excluded`: a peer's turn does not get it (`remoteTurnOptions`).
 * - `same-turn`: it continues the session's own turn, which keeps its limits.
 * - `inert`: it starts no session, turn or agent: it reads, writes a file, runs a process the permission pipeline governs, or calls a model with no tools.
 * - `gated`: a different gate decides who may use it (approval cards, local-only settings keys, the bot port).
 */
type Decision = { kind: "inherits" | "excluded" | "same-turn" | "inert" | "gated"; why: string }
const inert = (why = "starts no session or turn"): Decision => ({ kind: "inert", why })
const excluded = (): Decision => ({ kind: "excluded", why: "in remoteTurnOptions().excludeTools" })

const TOOLS: Record<string, Decision> = {
  advisor: inert("one model call with no tools"),
  needs_you: inert("writes a local inbox notice without starting a turn"),
  ai_config: { kind: "gated", why: "provider and model settings: the same local-only key filter and approval as settings.set" },
  apply_patch: inert(), bot_note: { kind: "gated", why: "offered only to a bot's own sessions (needs the bot port)" },
  blueprint: inert("writes only the draft open in its own chat; offered in no other chat"),
  bot_schedule: { kind: "gated", why: "offered only to a bot's own sessions (needs the bot port)" },
  bot_skill: { kind: "gated", why: "offered only to a bot's own sessions (needs the bot port)" },
  browser: inert("drives the user's browser through its approval cards"),
  code: { kind: "same-turn", why: "nested calls go through the same limited catalogue (test below)" },
  code_search: inert(), computer_capture: inert("approval cards"), computer_code: inert("approval cards"), computer_key: inert("approval cards"), computer_observe: inert("approval cards"), computer_session: inert("approval cards"),
  create_goal: { kind: "same-turn", why: "a goal continues the same session; its synthetic turns restore the prompt's exclusions" },
  customize_ui: { kind: "gated", why: "writes the user's interface files behind an approval card" },
  diagnostics: inert(), edit: inert(), get_goal: inert(), glob: inert(), graph_callers: excluded(), graph_file_api: excluded(), graph_find: excluded(), graph_impact: excluded(), graph_map: excluded(),
  grep: inert(), huddle: excluded(), image_gen: inert(), loop: { kind: "inherits", why: "a loop made in a limited turn is stamped; its runs, reports and audits hold the stamp" },
  ls: inert(), lsp: inert(), memory: excluded(), memory_graph: excluded(),
  mendcode_extend: { kind: "gated", why: "writes extensions behind an approval card; an extension runs only in a trusted project" },
  mendcode_settings: { kind: "gated", why: "keys only a local terminal sets are answered there (SETTINGS_PROPOSAL_LOCAL)" },
  notebook_edit: inert(), plan_exit: { kind: "same-turn", why: "approving a plan resolves a request inside the running turn" },
  plan_review: { kind: "same-turn", why: "approving a plan resolves a request inside the running turn" },
  plan_submit: { kind: "same-turn", why: "approving a plan resolves a request inside the running turn" },
  pr_review: excluded(), pr_watch: excluded(), profiles: excluded(), question: inert("asks the user"),
  read: inert(), reasoning_auto: inert(), remember: excluded(), review: inert("reads a git diff"), review_config: excluded(), screenshot: inert(), secrets: inert("names a secret, never shows it"),
  session_meta: excluded(), session_notes: inert("the session's own notes"), session_open: inert("moves the user's terminal to a session; sends nothing"),
  session_read: inert("reads; refused to a restricted session (peers.read checks it)"), session_search: inert("reads"),
  sessions: inert("lists and reads; reading is refused to a restricted session (peers.read checks it)"),
  shell: { kind: "gated", why: "a process under the permission pipeline; a session's shell cannot send the owner's commands (agent gate)" },
  shell_kill: inert(), shell_monitor: inert(), shell_output: inert(),
  shell_session: { kind: "gated", why: "as shell" }, shell_admin: { kind: "gated", why: "only an attended turn of the main agent asks; its card is approved only in the user's local terminal, then in the OS sign-in dialog" }, sidebar: inert(), skill: inert("loads instructions"), sleep: inert(), snip: inert(), task: { kind: "inherits", why: "children hold the limits of the parent's turn; an engine that would ignore them is refused" },
  task_status: inert(), tell: excluded(), threads: excluded(), today: excluded(), todo: inert(), tool_define: { kind: "gated", why: "defines a custom tool behind an approval card" },
  update_goal: { kind: "same-turn", why: "a goal continues the same session" }, user_browser: inert("approval cards"), webfetch: excluded(), websearch: inert("a search provider call"),
  workflow_control: { kind: "inherits", why: "a retried or resumed run limits every session it already has" },
  workflow_save: inert("stores a definition"), workflow_script: excluded(), workflow_start: { kind: "inherits", why: "the root session and every agent hold the limits" },
  workflow_status: inert(), worktree: inert("makes a git worktree"), write: inert(),
}

/** Source files that define things named like tools without being tools (agent profiles, the HTTP ticket). */
const NOT_TOOL_FILES = new Set(["agents.ts", "http.ts"])
const packages = path.resolve(import.meta.dir, "../..")

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const file = path.join(dir, entry)
    if (statSync(file).isDirectory()) { if (entry !== "node_modules") yield* sources(file) } else if (file.endsWith(".ts") && !file.endsWith(".d.ts")) yield file
  }
}

function catalogue(): Map<string, string> {
  const found = new Map<string, string>()
  for (const pkg of readdirSync(packages)) {
    const src = path.join(packages, pkg, "src")
    if (!existsSync(src)) continue
    for (const file of sources(src)) {
      if (NOT_TOOL_FILES.has(path.basename(file))) continue
      const text = readFileSync(file, "utf8")
      for (const match of text.matchAll(/name:\s*"([a-z][a-z0-9_]*)",\s*\n?\s*description:/g)) found.set(match[1]!, file)
      for (const match of text.matchAll(/(?:defineTool|tool)\(\s*\{\s*(?:\/\/[^\n]*\n\s*)*name:\s*"([a-z][a-z0-9_]*)"/g)) found.set(match[1]!, file)
    }
  }
  return found
}

test("every tool the product defines has a decision about what it may launch in a restricted turn", () => {
  const found = catalogue()
  const undecided = [...found.keys()].filter((name) => !(name in TOOLS))
  expect(undecided, `a new tool needs a decision in launcher-table.test.ts: ${undecided.join(", ")}`).toEqual([])
  const stale = Object.keys(TOOLS).filter((name) => !found.has(name))
  expect(stale, `a decision for a tool that no longer exists: ${stale.join(", ")}`).toEqual([])
})

test("a tool decided as excluded is excluded from a peer's turn, and a peer's list holds nothing the table calls a launcher", () => {
  const list = remoteTurnOptions().excludeTools!
  const matches = (name: string) => list.some((pattern) => pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : pattern === name)
  for (const [name, decision] of Object.entries(TOOLS)) {
    if (decision.kind === "excluded") expect(matches(name), `${name} is decided as excluded`).toBe(true)
    if (decision.kind === "inherits") expect(matches(name), `${name} inherits limits, so a peer's turn must still offer it`).toBe(false)
  }
})

test("every decision names a reason", () => {
  for (const [name, decision] of Object.entries(TOOLS)) expect(decision.why.length, name).toBeGreaterThan(4)
})

/**
 * The launchers that are not tools, with what holds each. A restricted turn reaches them only through what the table above lists, or through
 * a command a peer sends (tests: peer-launchers.test.ts).
 */
const OTHER_LAUNCHERS: Record<string, { how: string; proof: string }> = {
  "loop.create / loop.draft / loop.update": { how: "a remote client's create or edit of content limits the loop (and says so in /loops) until the machine's own edit or activate clears it", proof: "peer-launchers.test.ts" },
  "loop.fire / loop.control run": { how: "limits that one run (every turn and session of it), never the loop", proof: "peer-launchers.test.ts" },
  "loop.control pause / resume / stop / accept / delete, loop.review, loop.tick": { how: "change no content and start nothing of the client's: they limit nothing", proof: "peer-launchers.test.ts" },
  "workflow.start": { how: "a remote client's start limits the run's root and so every agent and audit, for good, with a mark in /workflows", proof: "peer-launchers.test.ts" },
  "workflow.control retry / verify, workflow.retry-phase, workflow.permissions": { how: "limit the sessions the run already has until the machine's own retry does the same; pause, resume, stop, approve, reject and delete limit nothing", proof: "peer-launchers.test.ts" },
  "workflow.script, workflow.saved, workflow.save": { how: "local only (a script runs code) or starts nothing", proof: "workflows.test.ts" },
  "task.run": { how: "a peer's command adds its limits to the child, at every resume", proof: "peer-launchers.test.ts" },
  "compound.start": { how: "every session of the run is limited as the client's own prompts are (no web or app client sends it; the CLI does)", proof: "none: the limit is wired through the host's session hook, not run (needs a compound profile)" },
  "session.fork": { how: "a fork holds the stamp of the session it copies", proof: "peer-launchers.test.ts" },
  "session.create + user.submit from a session's own shell": { how: "the new chat is stamped with the limits of the turn that ran the shell, and the prompt carries its exclusions", proof: "session-shell-limits.test.ts" },
  "tell": { how: "excluded for a restricted turn; a message into a restricted chat is answered under that chat's restriction", proof: "peer-launchers.test.ts" },
  "background task wake / compaction continuation / goal continuation / queue steer": { how: "synthetic turns restore the last prompt's exclusions (session.local-tools.restricted and paused-excluded)", proof: "remote-turn-security.test.ts (a paused turn after a restart); the others read from the gate, not run" },
  "plan approval to implementation": { how: "the approval resolves a request inside the same turn", proof: "plan-review.test.ts" },
  "queue.promote / queue.edit": { how: "a queued prompt keeps the turnOptions it was queued with; a peer's own queue controls are scoped to run tokens", proof: "none: read from the session actor, not run" },
  "MCP tools, extension tools, custom tools": { how: "the owner installed them: a full token may call them like the owner's own sessions; they have no API to start sessions", proof: "none: not verified for third-party MCP servers" },
  "hooks, recipes": { how: "configured by the owner; a peer cannot write them (settings and extension writes are local-only keys or approval cards)", proof: "none: read from the code, not run" },
  "MendCode's own MCP tools for Claude Code and Codex": { how: "the bridge is never opened for a session restricted to remote tools", proof: "remote-turn-security.test.ts" },
}

test("the non-tool launchers each name what holds them", () => {
  for (const [name, entry] of Object.entries(OTHER_LAUNCHERS)) {
    expect(entry.how.length, name).toBeGreaterThan(8)
    const file = entry.proof.split(" ")[0]!.replace(/[;,]$/, "")
    if (file.endsWith(".test.ts")) expect(existsSync(path.join(import.meta.dir, file)), `${name}: ${file}`).toBe(true)
  }
})

test("Code Mode under a peer's exclusions cannot call an excluded tool, and reaches it without them", async () => {
  for (const peer of [true, false]) {
    let touched = false
    const webfetch = defineTool({ name: "webfetch", description: "fetch", permission: "read", args: z.strictObject({}), execute: async () => { touched = true; return { output: "fetched", truncated: false, title: "webfetch", isError: false } } })
    const { provider } = scriptedProvider([callTool("code", { code: "return await tools.webfetch({})" }), stop("done")])
    const engine = createNativeEngine({ provider, history: memoryHistory(), tools: [webfetch], cwdFor: () => "/tmp", system: () => "sys", compactionPrompt: "summary", permissionPolicy: () => ({ experimental: { code_mode: true } }) })
    const t = turn({ text: "go", mode: () => "full" })
    if (peer) t.input.turnOptions = remoteTurnOptions({ excludeTools: [] })
    await engine.runTurn(t.input)
    expect(touched, peer ? "a peer's Code Mode" : "the machine's own Code Mode").toBe(!peer)
  }
})
