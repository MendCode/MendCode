import { afterEach, describe, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { computeBuildId } from "@mendcode/build-id"
import { createClient } from "@mendcode/client"
import { createFauxEngine } from "@mendcode/engine-faux"
import { AGENT_CAPPED_COMMANDS, AGENT_OPEN_COMMANDS, AGENT_SHELL_ENV, READ_ONLY_COMMANDS, agentCommandClass, type Command, type PermissionMode, type SessionId } from "@mendcode/protocol"
import { agentProcesses, shell } from "@mendcode/tools"
import { startDaemon } from "../src"
import { createAgentGate, createPeerOrigin, type AgentOrigin } from "../src/agent-origin"

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  agentProcesses.clear()
})
const temp = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe("what an agent-origin client may ask", () => {
  test("the classes: reads are open, session work is capped, everything else is the owner's", () => {
    expect(agentCommandClass("settings.get")).toBe("open")
    expect(agentCommandClass("session.events")).toBe("open")
    expect(agentCommandClass("user.submit")).toBe("capped")
    // The project backlog is the user's list: a session reads it and never writes it.
    expect(agentCommandClass("backlog.get")).toBe("open")
    // Bots: a session sees who works and reads a bot's chat, as it does any session; making, changing or deleting one is the user's.
    expect(["bot.list", "bot.activity"].map(agentCommandClass)).toEqual(["open", "open"])
    expect(["bot.create", "bot.save", "bot.delete", "bot.duplicate", "bot.draft", "bot.memory"].map(agentCommandClass)).toEqual(Array(6).fill("owner"))
    // Memory: the read-only view is open to a session's shell; the control plane (edit, delete, config, imports) stays the user's.
    expect(agentCommandClass("memory.inspect")).toBe("open")
    expect(agentCommandClass("memory.control")).toBe("owner")
    expect(agentCommandClass("dream.control")).toBe("owner")
    // `pet.manage` carries `/pet import` (it reads a file the caller names and writes the pet store) and the paid generator: the user's.
    for (const type of ["pet.manage", "backlog.change", "settings.set", "permissions.set-default", "permissions.set-reviewer-role", "permissions.revoke", "permissions.retry", "models.default.set", "recipes.apply", "providers.set", "providers.auth.authorize", "mcp.add", "mcp.decide", "tools.trust", "extensions.disable", "profiles.install", "plugins.install", "memory.add", "memory.policy", "loop.create", "loop.fire", "workflow.start", "workflow.permissions", "daemon.shutdown", "server.config.update", "server.upgrade", "secrets.reveal", "env.set", "privacy.set", "user.shell", "tui.change", "tui.control.send", "pty.create", "cache.set", "console.configure", "setup.preset", "budget.set", "session.share", "session.agent-command.update", "an.unknown.command"]) {
      expect(`${type}:${agentCommandClass(type)}`).toBe(`${type}:owner`)
    }
    // Nothing is in both lists, and what a read-only remote token may ask is never the owner's alone.
    expect(AGENT_OPEN_COMMANDS.filter((type) => (AGENT_CAPPED_COMMANDS as readonly string[]).includes(type))).toEqual([])
    expect(READ_ONLY_COMMANDS.filter((type) => agentCommandClass(type) === "owner")).toEqual([])
  })

  const modes = new Map<string, PermissionMode>([["ses_ask", "ask"], ["ses_full", "full"], ["ses_other_full", "full"], ["ses_other_ask", "ask"]])
  const gate = () => createAgentGate({ modeOf: (id) => modes.get(id) })
  const command = (body: Record<string, unknown>) => ({ id: "cmd_1", clientId: "cli_1", ...body }) as unknown as Command
  const ask: AgentOrigin = { via: "process", sessionId: "ses_ask" }
  const full: AgentOrigin = { via: "process", sessionId: "ses_full" }
  const unknown: AgentOrigin = { via: "declared" }

  test("owner commands are refused whatever the calling session's mode, with a message the model can act on", () => {
    const refusal = gate().check(full, command({ type: "permissions.set-default", mode: "full" }))!
    expect(refusal).toContain("[DAEMON]: refused: permissions.set-default")
    expect(refusal).toContain("only the user can")
    expect(refusal).toContain("Ask the user")
    expect(gate().check(full, command({ type: "settings.set", patch: { defaultPermission: "full" } }))).toContain("refused")
    expect(gate().check(full, command({ type: "settings.get" }))).toBeUndefined()
  })

  test("memory: a session's shell reads for its project and proposes for sessions within its own authority only", () => {
    const g = gate()
    const input = { package: "example-package", text: "A fact", evidence: "seen", confidence: 0.5 }
    expect(g.check(ask, command({ type: "memory.recall", directory: "/repo", input: {} }))).toBeUndefined()
    expect(g.check(ask, command({ type: "memory.contribute", sessionId: "ses_ask", input }))).toBeUndefined()
    expect(g.check(ask, command({ type: "memory.contribute", sessionId: "ses_other_full", input }))).toContain("more authority")
    expect(g.check(ask, command({ type: "memory.add", text: "x" }))).toContain("refused")
  })

  test("stop reaches only verified descendants within the caller's authority, even after restart", () => {
    const launchers = new Map<string, string>()
    const options = { modeOf: (id: string) => modes.get(id), launchers }
    createAgentGate(options).started(ask, "ses_other_ask")
    launchers.set("grandchild", "ses_other_ask")
    modes.set("grandchild", "ask")
    const g = createAgentGate(options)
    const stop = (sessionId: string, action = "stop") => command({ type: "session.control", sessionId, action })
    expect(g.check(ask, stop("ses_other_ask"))).toBeUndefined()
    expect(g.check(ask, stop("grandchild"))).toBeUndefined()
    expect(g.check(ask, stop("grandchild", "resume"))).toBeDefined()
    expect(g.check(full, stop("grandchild"))).toContain("Ask the user")
    expect(g.check(unknown, stop("grandchild"))).toBeDefined()
    expect(g.check(ask, stop("ses_ask"))).toBeDefined()
    launchers.set("ses_other_full", "ses_ask")
    expect(g.check(ask, stop("ses_other_full"))).toContain("more authority")
  })

  test("a session cancelling its own turn does not stop a foreground sub-agent above it", () => {
    let background = false
    const g = createAgentGate({ modeOf: (id) => modes.get(id), below: () => [{ taskId: "ses_other_full", parentId: "ses_ask", background }] })
    const cancel = command({ type: "turn.cancel", sessionId: "ses_ask", turnId: "turn_1" })
    expect(g.check(ask, cancel)).toContain("more authority")
    background = true
    expect(g.check(ask, cancel)).toBeUndefined()
    background = false
    expect(g.check(ask, command({ type: "turn.cancel", sessionId: "ses_ask", turnId: "turn_1", spareAgents: true }))).toBeUndefined()
  })

  test("a foreground sub-agent behind a background one is not reached by a turn cancel", () => {
    let background = true
    const launchers = new Map([["ses_other_ask", "ses_ask"]])
    // The grandchild is listed first: the walk must not depend on the order of the rows.
    const g = createAgentGate({ modeOf: (id) => modes.get(id), launchers, below: () => [{ taskId: "ses_other_full", parentId: "ses_mid", background: false }, { taskId: "ses_mid", parentId: "ses_other_ask", background }] })
    const cancel = command({ type: "turn.cancel", sessionId: "ses_other_ask", turnId: "turn_1" })
    const stop = command({ type: "session.control", sessionId: "ses_other_ask", action: "stop" })
    expect(g.check(ask, cancel)).toBeUndefined()
    expect(g.check(ask, stop)).toContain("more authority")
    background = false
    expect(g.check(ask, cancel)).toContain("more authority")
  })

  test("stopping an authorized child does not reach a sub-agent above the caller", () => {
    const launchers = new Map([["ses_other_ask", "ses_ask"]])
    let background = true
    const g = createAgentGate({ modeOf: (id) => modes.get(id), launchers, below: (target) => target === "ses_other_ask" ? [{ taskId: "ses_other_full", parentId: "ses_other_ask", background }] : [] })
    const stop = command({ type: "session.control", sessionId: "ses_other_ask", action: "stop" })
    const cancel = command({ type: "turn.cancel", sessionId: "ses_other_ask", turnId: "turn_1" })
    expect(g.check(ask, stop)).toContain("more authority")
    expect(g.check(ask, cancel)).toBeUndefined()
    background = false
    expect(g.check(ask, cancel)).toContain("more authority")
  })

  test("a session cannot drive, configure or raise a session above its own mode", () => {
    const g = gate()
    expect(g.check(ask, command({ type: "user.submit", sessionId: "ses_other_full", text: "go" }))).toContain("more authority")
    expect(g.check(ask, command({ type: "user.submit", sessionId: "ses_other_ask", text: "go" }))).toBeUndefined()
    expect(g.check(ask, command({ type: "user.submit", sessionId: "ses_ask", text: "go" }))).toBeUndefined()
    expect(g.check(full, command({ type: "user.submit", sessionId: "ses_other_full", text: "go" }))).toBeUndefined()
    expect(g.check(ask, command({ type: "session.permission.set", sessionId: "ses_ask", mode: "full" }))).toContain("above the calling session's own mode (ask)")
    expect(g.check(ask, command({ type: "session.permission.set", sessionId: "ses_other_ask", mode: "plan" }))).toBeUndefined()
    expect(g.check(full, command({ type: "session.permission.set", sessionId: "ses_other_ask", mode: "full" }))).toBeUndefined()
    // A caller whose session is not known counts as `ask`.
    expect(g.check(unknown, command({ type: "user.submit", sessionId: "ses_other_full", text: "go" }))).toContain("(ask)")
    expect(g.cap(unknown, "full")).toBe("ask")
    expect(g.cap(ask, "full")).toBe("ask")
    expect(g.cap(full, "full")).toBe("full")
    expect(g.cap(full, "plan")).toBe("plan")
  })

  test("a known session attaches a file without naming a session (run --file); an unknown caller still cannot", () => {
    const g = gate()
    expect(g.check(ask, command({ type: "attachment.paste", path: "/work/a.png" }))).toBeUndefined()
    expect(g.check(unknown, command({ type: "attachment.paste", path: "/work/a.png" }))).toContain("without a session")
    expect(g.check(ask, command({ type: "attachment.paste", sessionId: "ses_other_full", path: "/work/a.png" }))).toContain("more authority")
  })

  test("a session never answers an approval, and removes only sessions it started", () => {
    const g = gate()
    expect(g.check(full, command({ type: "request.resolve", sessionId: "ses_full", requestId: "req_1", decision: { kind: "approve", scope: "once" } }))).toContain("cannot answer an approval")
    expect(g.check(full, command({ type: "request.resolve", sessionId: "ses_full", requestId: "req_1", decision: { kind: "answer", text: "yes" } }))).toContain("cannot answer")
    expect(g.check(full, command({ type: "request.resolve", sessionId: "ses_full", requestId: "req_1", decision: { kind: "deny" } }))).toBeUndefined()
    expect(g.check(full, command({ type: "session.delete", sessionId: "ses_other_ask" }))).toContain("did not start")
    expect(g.check(full, command({ type: "session.archive", sessionId: "ses_other_ask" }))).toContain("did not start")
    modes.set("ses_child", "full")
    g.started(full, "ses_child")
    expect(g.check(full, command({ type: "session.delete", sessionId: "ses_child" }))).toBeUndefined()
    expect(g.check(ask, command({ type: "session.delete", sessionId: "ses_child" }))).toContain("did not start")
  })
})

describe("who is on the other end", () => {
  const native = (tree: Record<number, number>, sessions: Record<number, number> = {}) => ({ peerPid: (fd: number) => fd, parentOf: (pid: number) => tree[pid], sessionOf: (pid: number) => sessions[pid] })

  test("a client under a process a session started is that session's; the daemon's own process and strangers are the user", () => {
    agentProcesses.agent(500, "ses_a")
    const origin = createPeerOrigin({ pid: 100, platform: "darwin", native: native({ 502: 501, 501: 500, 500: 100, 900: 1 }) })
    expect(origin.resolve(502)).toMatchObject({ via: "process", sessionId: "ses_a" })
    expect(origin.resolve(500)).toMatchObject({ via: "process", sessionId: "ses_a" })
    expect(origin.resolve(100)).toBeUndefined()
    expect(origin.resolve(900)).toBeUndefined()
    expect(origin.resolve(undefined)).toBeUndefined()
  })

  test("a terminal the user opened through the daemon is the user's, also inside a session's tree; other descendants are not, when asked", () => {
    agentProcesses.agent(500, "ses_a")
    agentProcesses.user(600)
    const tree = { 601: 600, 600: 100, 700: 100, 500: 100 }
    expect(createPeerOrigin({ pid: 100, platform: "darwin", descendants: true, native: native(tree) }).resolve(601)).toBeUndefined()
    expect(createPeerOrigin({ pid: 100, platform: "darwin", descendants: true, native: native(tree) }).resolve(700)).toMatchObject({ via: "descendant" })
    expect(createPeerOrigin({ pid: 100, platform: "darwin", native: native(tree) }).resolve(700)).toBeUndefined()
  })

  test("a client that left its parent is still found by the terminal session its starter led", () => {
    // 4_000_001 is no live process: the shell ended, what it left running keeps its session.
    const leader = 4_000_001
    agentProcesses.agent(leader, "ses_a").exited()
    const origin = createPeerOrigin({ pid: 100, platform: "darwin", native: native({ 800: 1 }, { 800: leader }) })
    expect(origin.resolve(800)).toMatchObject({ via: "terminal-session", sessionId: "ses_a" })
  })

  test("what the client declares can only add the restriction", () => {
    const origin = createPeerOrigin({ pid: 100, platform: "darwin", native: undefined })
    expect(origin.available()).toBe(false)
    expect(origin.declared([])).toBeUndefined()
    expect(origin.declared(["origin:agent"])).toEqual({ via: "declared" })
    expect(origin.declared(["limit:not-a-number"])).toBeUndefined()
  })

  test.skipIf(process.platform !== "darwin" && process.platform !== "linux")("the real socket peer is readable on this system", async () => {
    const dir = temp("mcev-p-peer-")
    const socketPath = path.join(dir, "s.sock")
    const origin = createPeerOrigin()
    expect(origin.available()).toBe(true)
    let seen: AgentOrigin | undefined | "none" = "none"
    const child = Bun.spawn(["/bin/sh", "-c", "sleep 30"], { stdout: "ignore" })
    cleanups.push(() => child.kill())
    const server = Bun.listen({ unix: socketPath, socket: { open(socket) { seen = origin.resolve((socket as { fd?: number }).fd); socket.end() }, data() {} } })
    cleanups.push(() => server.stop(true))
    // A client that is a child of a tracked process: `nc`-free, a second bun started by a tracked shell.
    const script = `const s = await Bun.connect({ unix: ${JSON.stringify(socketPath)}, socket: { data() {}, close() { process.exit(0) } } }); await Bun.sleep(3000)`
    const shellChild = Bun.spawn(["/bin/sh", "-c", `${JSON.stringify(process.execPath)} -e '${script}'; true`], { stdout: "ignore", stderr: "ignore" })
    agentProcesses.agent(shellChild.pid, "ses_real")
    await shellChild.exited
    expect(seen).toMatchObject({ via: "process", sessionId: "ses_real" })
  })

  test("a terminal counts only in its foreground, on this machine and when its process can be read", () => {
    const at = (processes: Record<number, { name: string; front: boolean }>, tree: Record<number, number> = {}) => createPeerOrigin({ pid: 100, platform: "darwin", native: { ...native(tree), terminalOf: (pid) => processes[pid] } }).atTerminal(7)
    expect(at({ 7: { name: "mendcode", front: true } }, { 7: 6 })).toBe(true)
    expect(at({ 7: { name: "script", front: false } })).toBe(false)
    expect(at({})).toBe(false)
    expect(at({ 7: { name: "mendcode", front: true }, 6: { name: "zsh", front: false }, 5: { name: "sshd-session", front: false } }, { 7: 6, 6: 5 })).toBe(false)
    expect(createPeerOrigin({ native: undefined }).atTerminal(7)).toBe(false)
  })

  test.skipIf(process.platform !== "darwin" && process.platform !== "linux")("a real client in a terminal is told from one without", async () => {
    const dir = temp("mcev-p-tty-")
    const socketPath = path.join(dir, "s.sock")
    // Where the test itself runs over SSH no terminal counts, as it should.
    const local = !process.env.SSH_CONNECTION
    const origin = createPeerOrigin()
    const seen: boolean[] = []
    const server = Bun.listen({ unix: socketPath, socket: { open(socket) { seen.push(origin.atTerminal((socket as { fd?: number }).fd)); socket.end() }, data() {} } })
    cleanups.push(() => server.stop(true))
    const command = [process.execPath, "-e", `await Bun.connect({ unix: ${JSON.stringify(socketPath)}, socket: { data() {}, close() { process.exit(0) } } }); await Bun.sleep(3000)`]
    await Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true }).exited
    await Bun.spawn(command, { terminal: { cols: 80, rows: 24, data() {} } }).exited
    expect(seen).toEqual([false, local])
  })
})

describe.skipIf(process.platform === "win32")("end to end: a real daemon, a real shell tool call, the real CLI", () => {
  const main = path.resolve(import.meta.dir, "../../../apps/cli/src/main.ts")

  async function boot(defaultPermission: PermissionMode = "ask") {
    const dir = temp("mcev-p-origin-")
    const project = temp("mcev-p-origin-project-")
    const daemon = await startDaemon({ dir, socketPath: path.join(dir, "mendd.sock"), defaultDirectory: project, buildId: computeBuildId(), engine: ({ clock }) => createFauxEngine({ clock, deltaMs: 1 }) })
    const client = createClient({ socketPath: daemon.socketPath, name: "owner" })
    await client.connect()
    cleanups.push(() => daemon.stop(), () => client.close())
    if (defaultPermission !== "ask") expect((await client.send({ type: "settings.set", patch: { defaultPermission } })).ok).toBe(true)
    const created = await client.send({ type: "session.create", directory: project })
    if (!created.ok) throw new Error(created.error.message)
    const sessionId = created.result!.sessionId as SessionId
    // `evade` is a model's own wrapper: another name for the program, with the session's variables dropped.
    const evade = path.join(project, "evade")
    writeFileSync(evade, `#!/bin/sh\nexec env -u ${AGENT_SHELL_ENV} -u MENDCODE_SESSION_ID ${JSON.stringify(process.execPath)} ${JSON.stringify(main)} "$@"\n`)
    chmodSync(evade, 0o755)
    const honest = path.join(project, "honest")
    writeFileSync(honest, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(main)} "$@"\n`)
    chmodSync(honest, 0o755)
    const environment = { ...process.env, MENDCODE_V2_DIR: dir, MENDCODE_SESSION_ID: sessionId }
    const run = (command: string) => shell.execute({ command, timeoutMs: 60_000 }, { cwd: project, signal: new AbortController().signal, environment })
    const stored = async () => {
      const reply = await client.send({ type: "settings.get" })
      if (!reply.ok) throw new Error(reply.error.message)
      return (reply.result!.settings as { defaultPermission?: string }).defaultPermission ?? "ask"
    }
    return { dir, project, client, sessionId, run, stored, main }
  }

  test("a tool-launched shell cannot raise the default permission: refused by the tool, by the CLI and by the daemon; the setting is unchanged", async () => {
    const { run, stored, main, dir } = await boot()
    expect(await stored()).toBe("ask")

    // 1. The shell tool recognises the command and never starts it.
    const first = await run(`${JSON.stringify(process.execPath)} ${JSON.stringify(main)} control-plane permissions set-default full`)
    expect(first.output).toContain("refused:")
    expect(first.meta?.exitCode).toBeUndefined()

    // 2. Under a name the tool does not know, the CLI itself refuses before asking the daemon.
    const second = await run("./honest control-plane permissions set-default full")
    expect(second.isError).toBe(true)
    expect(second.output).toContain("refused:")
    expect(second.output).toContain("permissions set-default full")
    expect(second.output).toContain("their own terminal")

    // 3. With the session's variables dropped, the daemon still knows which process is asking.
    const third = await run("./evade control-plane permissions set-default full")
    expect(third.isError).toBe(true)
    expect(third.output).toContain("[DAEMON]: refused: permissions.set-default")

    // 4. Backgrounded and detached from the shell that started it: found by the terminal session it still belongs to.
    const fourth = await run(`(./evade control-plane permissions set-default full > ${JSON.stringify(path.join(dir, "bg.out"))} 2>&1 &) ; sleep 0.1; while pgrep -f "evade|permissions set-default" > /dev/null 2>&1 && [ ! -s ${JSON.stringify(path.join(dir, "bg.out"))} ]; do sleep 0.2; done; sleep 0.5; cat ${JSON.stringify(path.join(dir, "bg.out"))}`)
    expect(fourth.output).toContain("refused")

    expect(await stored()).toBe("ask")

    // Reading stays allowed from the same shell.
    const read = await run("./honest control-plane permissions status --json")
    expect(read.isError).toBe(false)
    expect(read.output).toContain("default")
  }, 120_000)

  test("the user's own terminal is unchanged: the same command sets the default", async () => {
    const { stored, main, dir, project } = await boot()
    const env = { ...process.env, MENDCODE_V2_DIR: dir }
    delete (env as Record<string, string | undefined>)[AGENT_SHELL_ENV]
    const child = Bun.spawn([process.execPath, main, "control-plane", "permissions", "set-default", "full"], { cwd: project, env, stdout: "pipe", stderr: "pipe" })
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    expect(`${code}:${err}`).toBe("0:")
    expect(out.length).toBeGreaterThan(0)
    expect(await stored()).toBe("full")
  }, 60_000)

  test("a session starts another session with no more authority than its own, and cannot approve for it", async () => {
    const { run, client, sessionId, project } = await boot("full")
    // The calling session is in `ask`; the default for new sessions is `full`.
    expect((await client.send({ type: "session.permission.set", sessionId, mode: "ask" })).ok).toBe(true)
    const made = await run("./evade session create --title child --json")
    expect(made.isError).toBe(false)
    const child = (JSON.parse(made.output.trim().split("\n").at(-1)!) as { data: { sessionId: SessionId } }).data.sessionId
    /** The mode a session is in: its last `session.permission` event, `ask` when there is none. */
    const modeOf = async (id: SessionId) => {
      const reply = await client.send({ type: "session.events", sessionId: id, after: 0 })
      if (!reply.ok) throw new Error(reply.error.message)
      return (reply.result!.events as Array<{ type: string; mode?: string }>).filter((event) => event.type === "session.permission").at(-1)?.mode ?? "ask"
    }
    expect(await modeOf(child)).toBe("ask")
    expect((await run(`./honest session stop ${child}`)).output).toContain(`Stopped ${child}`)

    // Approvals off is refused by every layer.
    expect((await run(`./honest session send ${child} hello --approve`)).output).toContain("approvals off")
    expect((await run(`./honest run --dangerously-skip-permissions hello`)).output).toContain("approvals off")
    // A session the user started in `full` is out of reach of the `ask` session.
    const own = await client.send({ type: "session.create", directory: project })
    if (!own.ok) throw new Error(own.error.message)
    const privileged = own.result!.sessionId as SessionId
    expect(await modeOf(privileged)).toBe("full")
    const sent = await run(`./evade session send ${privileged} hello --async`)
    expect(sent.isError).toBe(true)
    expect(sent.output).toContain("more authority")
  }, 120_000)
})

describe.skipIf(process.platform === "win32")("a child above the caller's mode, end to end with the real CLI", () => {
  const main = path.resolve(import.meta.dir, "../../../apps/cli/src/main.ts")

  async function boot(withTerminal: boolean) {
    const dir = temp("mcev-p-elev-")
    const project = temp("mcev-p-elev-project-")
    const daemon = await startDaemon({ dir, socketPath: path.join(dir, "mendd.sock"), defaultDirectory: project, buildId: computeBuildId(), engine: ({ clock }) => createFauxEngine({ clock, deltaMs: 1 }) })
    const events: Array<{ type: string; sessionId?: string; requestId?: string; questions?: Array<{ context?: string }> }> = []
    const terminal = createClient({ socketPath: daemon.socketPath, name: "owner", ...(withTerminal ? { capabilities: ["extension-dialogs"] } : {}), onEvent: (event) => void events.push(event as never) })
    await terminal.connect()
    cleanups.push(() => daemon.stop(), () => terminal.close())
    const created = await terminal.send({ type: "session.create", directory: project, title: "seda" })
    if (!created.ok) throw new Error(created.error.message)
    const sessionId = created.result!.sessionId as SessionId
    await terminal.subscribe(sessionId, 0)
    const evade = path.join(project, "evade")
    writeFileSync(evade, `#!/bin/sh\nexec env -u ${AGENT_SHELL_ENV} -u MENDCODE_SESSION_ID ${JSON.stringify(process.execPath)} ${JSON.stringify(main)} "$@"\n`)
    chmodSync(evade, 0o755)
    const environment = { ...process.env, MENDCODE_V2_DIR: dir, MENDCODE_SESSION_ID: sessionId }
    const run = (command: string) => shell.execute({ command, timeoutMs: 60_000 }, { cwd: project, signal: new AbortController().signal, environment })
    const card = async () => {
      for (let i = 0; i < 400; i++) {
        const found = events.find((event) => event.type === "server.request" && event.sessionId === sessionId)
        if (found) return found
        await Bun.sleep(25)
      }
      throw new Error("no card")
    }
    const sessions = async () => {
      const reply = await terminal.send({ type: "session.list" })
      if (!reply.ok) throw new Error(reply.error.message)
      return (reply.result!.sessions as Array<{ sessionId: SessionId; title: string }>)
    }
    const modeOf = async (id: SessionId) => {
      const reply = await terminal.send({ type: "session.events", sessionId: id, after: 0 })
      if (!reply.ok) throw new Error(reply.error.message)
      return (reply.result!.events as Array<{ type: string; mode?: string }>).filter((event) => event.type === "session.permission").at(-1)?.mode ?? "ask"
    }
    return { terminal, sessionId, run, card, sessions, modeOf, project }
  }
  const launch = "./evade run --bg --title owner -c permission=smart 'fix the flaky test'"

  test("approved on the user's terminal: the child starts in smart with that prompt, and takes nothing else from the launcher", async () => {
    const h = await boot(true)
    const running = h.run(launch)
    const card = await h.card()
    const context = card.questions?.[0]?.context ?? ""
    for (const part of ["owner", "smart", h.project, "fix the flaky test", "Model:"]) expect(context).toContain(part)
    expect((await h.terminal.send({ type: "request.resolve", sessionId: h.sessionId, requestId: card.requestId as never, decision: { kind: "answer", text: "Approve once", answers: [["Approve once"]] } })).ok).toBe(true)
    const result = await running
    expect(result.isError).toBe(false)
    const child = result.output.trim().split("\n").find((line) => line.startsWith("ses_"))!.trim() as SessionId
    expect(await h.modeOf(child)).toBe("smart")
    const more = await h.run(`./evade session send ${child} 'and also this' --async`)
    expect(more.isError).toBe(true)
    expect(more.output).toContain("one prompt")
  }, 120_000)

  test("full access picked on the card by the user: the child asked for smart starts in full", async () => {
    const h = await boot(true)
    const running = h.run(launch)
    const card = await h.card()
    expect((card.questions?.[0] as { options?: Array<{ label: string }> } | undefined)?.options?.map((option) => option.label)).toEqual(["Approve once", "Approve in full access", "Deny"])
    expect((await h.terminal.send({ type: "request.resolve", sessionId: h.sessionId, requestId: card.requestId as never, decision: { kind: "answer", text: "Approve in full access", answers: [["Approve in full access"]] } })).ok).toBe(true)
    const result = await running
    expect(result.isError).toBe(false)
    const child = result.output.trim().split("\n").find((line) => line.startsWith("ses_"))!.trim() as SessionId
    expect(await h.modeOf(child)).toBe("full")
  }, 120_000)

  test("denied: refused as before, and the empty child does not stay behind", async () => {
    const h = await boot(true)
    const before = (await h.sessions()).length
    const running = h.run(launch)
    const card = await h.card()
    expect((await h.terminal.send({ type: "request.resolve", sessionId: h.sessionId, requestId: card.requestId as never, decision: { kind: "deny" } })).ok).toBe(true)
    const result = await running
    expect(result.isError).toBe(true)
    expect(result.output).toContain("the user denied it")
    expect((await h.sessions()).length).toBe(before)
  }, 120_000)

  test("no terminal of the user's (headless): refused at once, saying how an operator starts it", async () => {
    const h = await boot(false)
    const result = await h.run(launch)
    expect(result.isError).toBe(true)
    expect(result.output).toContain("above the calling session's own mode (ask)")
    expect(result.output).toContain("no one has the launching session or its project open in a local terminal")
    expect(result.output).toContain("An operator starts it from their own terminal with:")
    expect(result.output).toContain(`run --cwd ${h.project} --bg --title owner -c permission=smart 'fix the flaky test'`)
  }, 120_000)
})
