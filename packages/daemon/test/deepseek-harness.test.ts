import { afterEach, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createClient } from "@mendcode/client"
import { createFauxEngine } from "@mendcode/engine-faux"
import { createAcpAgents, createAcpEngine } from "@mendcode/engine-acp"
import type { EngineEvent, EngineResolution, TurnInput } from "@mendcode/kernel"
import { createIdFactory } from "@mendcode/protocol"
import { createAcpSettings } from "../../store/src/acp-settings"
import { createAcpRegistry } from "../src/acp-registry"
import { startDaemon } from "../src"
import { remoteTokens } from "../src/remote"

const dirs: string[] = []
const ids = createIdFactory()
function temp() { const dir = mkdtempSync(join(tmpdir(), "mend-dsh-")); dirs.push(dir); return dir }
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

test("registry detects dsh without running it and adds only the exact configuration", () => {
  const dir = temp()
  const marker = join(dir, "executed")
  const binary = join(dir, "dsh")
  writeFileSync(binary, `#!/bin/sh\ntouch '${marker}'\n`)
  chmodSync(binary, 0o700)
  const file = join(dir, "acp-agents.json")
  const original = { user: { command: "user", args: ["--stdio"] } }
  writeFileSync(file, JSON.stringify(original))
  const bridge = createAcpSettings(dir)
  const checked: string[] = []
  const saved: unknown[] = []
  const registry = createAcpRegistry({ settings: () => ({ acpAgents: bridge.get() }), save: (patch) => { saved.push(patch); bridge.prepare(patch.acpAgents)(); return { acpAgents: bridge.get() } }, which: (command) => { checked.push(command); return Bun.which(command, { PATH: dir }) } })
  expect(registry.list().agents.find((agent) => agent.id === "deepseek-harness")).toMatchObject({ name: "DeepSeek Harness (official, ACP)", command: "dsh", args: ["--profile", "acp"], installed: true, configured: false })
  expect(checked.filter((command) => command === "dsh")).toHaveLength(1)
  expect(existsSync(marker)).toBe(false)
  rmSync(binary)
  const missing = registry.list().agents.find((agent) => agent.id === "deepseek-harness")!
  expect(missing.installed).toBe(false)
  expect(missing.install).toContain("PATH")
  registry.add("deepseek-harness")
  expect(saved).toEqual([{ acpAgents: { "deepseek-harness": { command: "dsh", args: ["--profile", "acp"], envKeys: [] } } }])
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ ...original, "deepseek-harness": { command: "dsh", args: ["--profile", "acp"] } })
  const before = readFileSync(file, "utf8")
  expect(() => registry.add("deepseek-harness")).toThrow()
  expect(() => registry.add("unknown")).toThrow()
  expect(readFileSync(file, "utf8")).toBe(before)
  writeFileSync(file, "invalid json")
  expect(() => registry.add("deepseek-harness")).toThrow()
  expect(readFileSync(file, "utf8")).toBe("invalid json")
})

test("daemon rejects disabled, remote, duplicate, unknown and corrupt requests", async () => {
  const dir = temp()
  const daemon = await startDaemon({ dir, socketPath: join(dir, "mendd.sock"), listen: "127.0.0.1:0", engine: ({ clock }) => createFauxEngine({ clock, deltaMs: 1 }) })
  const local = createClient({ name: "user", socketPath: daemon.socketPath, reconnect: false })
  let remote: ReturnType<typeof createClient> | undefined
  try {
    await local.connect()
    expect(await local.send({ type: "acp.registry", operation: "add", agentId: "deepseek-harness" })).toMatchObject({ ok: false, error: { code: "forbidden" } })
    await local.send({ type: "settings.set", patch: { tier: "full" } })
    const token = remoteTokens(dir).create({ name: "user" }).token
    remote = createClient({ name: "user", remote: { hostname: "127.0.0.1", port: daemon.remotePort!, token }, reconnect: false })
    await remote.connect()
    expect(await remote.send({ type: "acp.registry", operation: "add", agentId: "deepseek-harness" })).toMatchObject({ ok: false, error: { code: "forbidden" } })
    expect(await local.send({ type: "acp.registry", operation: "add", agentId: "unknown" })).toMatchObject({ ok: false, error: { code: "invalid_command" } })
    expect((await local.send({ type: "acp.registry", operation: "add", agentId: "deepseek-harness" })).ok).toBe(true)
    const file = join(dir, "acp-agents.json")
    const before = readFileSync(file, "utf8")
    expect(await local.send({ type: "acp.registry", operation: "add", agentId: "deepseek-harness" })).toMatchObject({ ok: false, error: { code: "invalid_command" } })
    expect(readFileSync(file, "utf8")).toBe(before)
    writeFileSync(file, "invalid json")
    expect(await local.send({ type: "acp.registry", operation: "add", agentId: "deepseek-harness" })).toMatchObject({ ok: false, error: { code: "invalid_command" } })
    expect(readFileSync(file, "utf8")).toBe("invalid json")
  } finally { remote?.close(); local.close(); await daemon.stop() }
})

test("configured harness loads and uses only simulated ACP capabilities", async () => {
  const dir = temp()
  const log = join(dir, "messages")
  const binary = join(dir, "dsh")
  const fixture = join(import.meta.dir, "../../engine-acp/test/fake-agent.ts")
  writeFileSync(binary, `#!/bin/sh\nexport FAKE_ACP_LOG='${log}'\nexec '${process.execPath}' '${fixture}'\n`)
  chmodSync(binary, 0o700)
  const bridge = createAcpSettings(dir)
  const registry = createAcpRegistry({ settings: () => ({ acpAgents: bridge.get() }), save: (patch) => { bridge.prepare(patch.acpAgents)(); return { acpAgents: bridge.get() } }, which: () => null })
  registry.add("deepseek-harness")
  const agents = createAcpAgents({ dir })
  expect(agents.get("deepseek-harness")).toEqual({ command: "dsh", args: ["--profile", "acp"] })
  expect(agents.models().map((model) => [model.id, model.efforts])).toEqual([["acp:deepseek-harness", []]])
  const engine = createAcpEngine({ agents: { get: (name) => { const config = agents.get(name); return config ? { ...config, command: binary } : undefined } }, agentFor: () => agents.agentOf("acp:deepseek-harness"), cwdFor: () => dir, hostServers: () => [{ type: "http", name: "user", url: "http://127.0.0.1:1/mcp", headers: [] }] })
  const run = (text: string, answer: EngineResolution = { kind: "abandoned" }, controller = new AbortController()) => {
    const events: EngineEvent[] = []
    const input: TurnInput = { sessionId: ids("session"), turnId: ids("turn"), text, attachments: [], signal: controller.signal, newItemId: () => ids("item"), emit: (event) => { events.push(event); if (text === "slow" && event.type === "item.delta") controller.abort() }, ask: async () => answer, permissionMode: () => "ask", setPermissionMode: () => undefined }
    return { events, result: engine.runTurn(input) }
  }
  try {
    const hello = run("hello")
    expect(await hello.result).toEqual({ status: "ok" })
    expect(hello.events.filter((event) => event.type === "item.delta").map((event) => event.text).join("")).toBe("thinkingHello there")
    for (const [answer, expected] of [[{ kind: "approve", scope: "once" }, "picked:allow-1"], [{ kind: "deny" }, "picked:reject-1"]] as const) {
      const turn = run("tool", answer)
      expect(await turn.result).toEqual({ status: "ok" })
      expect(turn.events.some((event) => event.type === "item.completed" && event.text === expected)).toBe(true)
    }
    expect(await run("slow").result).toEqual({ status: "ok" })
    const messages = readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line))
    expect(messages.find((message) => message.method === "initialize").params.clientCapabilities).toMatchObject({ fs: { readTextFile: false, writeTextFile: false }, terminal: false })
    expect(messages.filter((message) => message.method === "session/new").every((message) => message.params.mcpServers.length === 0)).toBe(true)
    expect(messages.some((message) => message.method === "session/cancel")).toBe(true)
    expect(agents.models().map((model) => model.id)).toEqual(["acp:deepseek-harness"])
  } finally { engine.stop() }
})
