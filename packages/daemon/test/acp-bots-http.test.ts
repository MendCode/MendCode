import { afterEach, expect, test } from "bun:test"
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { LOCAL_KEY_FILE, LOCAL_KEY_HEADER } from "../src/http"
import { execFileSync } from "node:child_process"
import path from "node:path"
import { createFauxEngine } from "@mendcode/engine-faux"
import type { EnginePort } from "@mendcode/kernel"
import { createIdFactory, type ModelInfo } from "@mendcode/protocol"
import { startDaemon } from "../src/daemon"
import { remoteTokens } from "../src/remote"
import { offerConnectorAgents } from "../src/bot-connector-agents"
import { cleanTemps, tempDir } from "../../../apps/cli/test/session-ui-harness"

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); cleanTemps() })
const ids = createIdFactory()
const NATIVE: ModelInfo[] = [{ id: "gpt-6-luna", name: "GPT-6-Luna", efforts: [] }]
const BOTS: ModelInfo[] = [{ id: "acp:hermes-helper", name: "hermes-helper harness", efforts: [] }]

async function boot() {
  const dir = tempDir(), project = realpathSync(tempDir())
  const tokens = remoteTokens(dir)
  const full = tokens.create({ name: "full" }).token
  const observer = tokens.create({ name: "observer", readOnly: true }).token
  const turns: Array<{ model?: string }> = []
  const daemon = await startDaemon({
    dir, defaultDirectory: project, socketPath: path.join(dir, "mendd.sock"), http: { enabled: true, port: 0 }, extensionsEnabled: false, log: () => {},
    info: { engine: "native", model: "gpt-6-luna" },
    models: { selectable: true, defaults: { model: "gpt-6-luna" }, list: () => [...NATIVE, ...BOTS] },
    engine: () => ({ async runTurn(input: { selection?: { model?: { model: string } } }) { turns.push(input.selection?.model ? { model: input.selection.model.model } : {}); return { status: "ok" } }, needsCompaction: () => false, compact: async () => ({ status: "ok" }) }) as unknown as EnginePort,
  })
  cleanup.push(() => daemon.stop())
  const clientId = ids("client")
  const local = { [LOCAL_KEY_HEADER]: readFileSync(path.join(dir, LOCAL_KEY_FILE), "utf8").trim() }
  const call = async (input: Record<string, unknown>, options: { token?: string; headers?: Record<string, string> } = {}) => {
    const response = await fetch(new URL("/command", daemon.httpUrl!), {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${options.token ?? full}`, ...local, ...options.headers },
      body: JSON.stringify({ id: ids("command"), clientId, ...input }),
    })
    return { status: response.status, body: (await response.json()) as Record<string, any> }
  }
  return { daemon, dir, project, full, observer, call, tokens, local }
}

test("ACP turns over HTTP: a loopback client with a full token runs them; tunnels, read-only tokens and other models stay refused", async () => {
  const h = await boot()
  const created = await h.call({ type: "session.create", directory: h.project, choice: { model: "gpt-6-luna" } })
  const sessionId = created.body.sessionId as string
  const submit = (options?: Parameters<typeof h.call>[1]) => h.call({ type: "user.submit", sessionId, text: "hi", attachments: [], selection: { model: { model: "acp:hermes-helper" } } }, options)
  expect((await submit()).status).toBe(200)
  // A tunnel on this machine reaches the loopback port too: its forwarding headers say the client is elsewhere.
  expect((await submit({ headers: { "x-forwarded-for": "203.0.113.9" } })).status).toBe(403)
  expect((await submit({ headers: { host: "bots.example.com" } })).status).toBe(403)
  // A TCP tunnel adds no header and can send `Host: localhost`; it cannot read the owner-only key file.
  expect((await submit({ headers: { host: "localhost", [LOCAL_KEY_HEADER]: "" } })).status).toBe(403)
  expect((await submit({ headers: { host: "localhost", [LOCAL_KEY_HEADER]: "0".repeat(64) } })).status).toBe(403)
  // A header of the right length in characters but not in bytes is refused, never a server error.
  expect((await submit({ headers: { host: "localhost", [LOCAL_KEY_HEADER]: "é".repeat(64) } })).status).toBe(403)
  expect(statSync(path.join(h.dir, LOCAL_KEY_FILE)).mode & 0o077).toBe(0)
  expect((await submit({ token: h.observer })).status).toBe(403)
  // The allowance covers ACP agents only.
  const pi = await h.call({ type: "user.submit", sessionId, text: "hi", attachments: [], selection: { model: { model: "pi:local" } } })
  expect(pi.status).not.toBe(200)
})

test("a turn that names an ACP bot makes the session's model that bot", async () => {
  const h = await boot()
  const created = await h.call({ type: "session.create", directory: h.project, choice: { model: "gpt-6-luna" } })
  const sessionId = created.body.sessionId as string
  expect((await h.call({ type: "user.submit", sessionId, text: "hi", attachments: [], selection: { model: { model: "acp:hermes-helper" } } })).status).toBe(200)
  const listed = await h.call({ type: "session.list", roots: true })
  expect(listed.body.sessions.find((session: { sessionId: string }) => session.sessionId === sessionId).model).toMatchObject({ model: "acp:hermes-helper" })
  void mkdirSync; void writeFileSync; void createFauxEngine
})

test("bots leave the ChatGPT provider: one acp provider lists them by their own name and real model, and sessions name that provider", async () => {
  const h = await boot()
  offerConnectorAgents("hermes-", { "hermes-helper": { command: "hermes", args: [] } }, { "hermes-helper": { name: "Helper", origin: "hermes", model: "gpt-5.5" } })
  cleanup.push(() => offerConnectorAgents("hermes-", {}))
  const providers = await (await fetch(new URL("/provider", h.daemon.httpUrl!), { headers: { authorization: `Bearer ${h.full}` } })).json() as { all: Array<{ id: string; models: Record<string, any> }>; connected: string[] }
  expect(Object.keys(providers.all.find((entry) => entry.id === "chatgpt")!.models)).toEqual(["gpt-6-luna"])
  const acp = providers.all.find((entry) => entry.id === "acp")!
  expect(acp.models["acp:hermes-helper"]).toMatchObject({ name: "Helper", providerID: "acp", bot: { agent: "hermes-helper", origin: "hermes", name: "Helper", model: "gpt-5.5" } })
  expect(providers.connected).toContain("acp")
  // A session on the bot reports the same provider, and a client may still name it the way older builds did.
  const created = await h.call({ type: "session.create", directory: h.project, choice: { model: "acp:hermes-helper" } })
  const sessionId = created.body.sessionId as string
  const session = await (await fetch(new URL(`/session/${sessionId}`, h.daemon.httpUrl!), { headers: { authorization: `Bearer ${h.full}` } })).json() as { model?: { providerID: string; modelID: string } }
  expect(session.model).toMatchObject({ providerID: "acp", modelID: "acp:hermes-helper" })
  for (const providerID of ["acp", "openai", "chatgpt"]) {
    const set = await fetch(new URL(`/session/${sessionId}/message`, h.daemon.httpUrl!), { method: "POST", headers: { authorization: `Bearer ${h.full}`, "content-type": "application/json", ...h.local }, body: JSON.stringify({ model: { providerID, modelID: "acp:hermes-helper" }, parts: [{ type: "text", text: "hi" }] }) })
    expect(set.status).toBe(200)
  }
})

test("a chat whose first turn never ran is reused by the next create that asks for it, and never once it has a turn", async () => {
  const h = await boot()
  const create = async (body: Record<string, unknown>) => (await (await fetch(new URL("/session", h.daemon.httpUrl!), { method: "POST", headers: { authorization: `Bearer ${h.full}`, "content-type": "application/json", "x-opencode-directory": h.project }, body: JSON.stringify(body) })).json()) as { id: string }
  const first = await create({ model: { providerID: "openai", modelID: "gpt-6-luna" } })
  // Without the flag a create is always new: nothing changes for clients that do not ask.
  const second = await create({ model: { providerID: "openai", modelID: "gpt-6-luna" } })
  expect(second.id).not.toBe(first.id)
  const again = await create({ reuseEmpty: true, model: { providerID: "acp", modelID: "acp:hermes-helper" } })
  expect([first.id, second.id]).toContain(again.id)
  expect(h.daemon.store.listSessions({ limit: 50 })).toHaveLength(2)
  expect(h.daemon.store.sessionModel(again.id as never)?.model).toBe("acp:hermes-helper")
  // Once it has a turn it is not empty any more.
  expect((await h.call({ type: "user.submit", sessionId: again.id, text: "hi", attachments: [], selection: { model: { model: "acp:hermes-helper" } } })).status).toBe(200)
  const next = await create({ reuseEmpty: true, model: { providerID: "acp", modelID: "acp:hermes-helper" } })
  expect(next.id).not.toBe(again.id)
  expect(h.daemon.store.listSessions({ limit: 50 }).filter((session) => session.sessionId === again.id)).toHaveLength(1)
})

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdio: "pipe" })

test("a session of the same project or one of its worktrees reads by id; another project's still does not, and the error names the folder", async () => {
  const h = await boot()
  git(h.project, "init", "-q", "-b", "main"); writeFileSync(path.join(h.project, "a.txt"), "a"); git(h.project, "add", "."); git(h.project, "commit", "-q", "-m", "init")
  const worktree = path.join(realpathSync(tempDir()), "wt")
  git(h.project, "worktree", "add", "-q", "-b", "feature", worktree)
  const other = realpathSync(tempDir())
  const make = (directory: string) => { const id = ids("session"); h.daemon.store.createSession({ id, directory, title: "", origin: "cli" } as never); return id }
  const inWorktree = make(worktree), inOther = make(other)
  const get = (id: string, route = "") => fetch(new URL(`/session/${id}${route}`, h.daemon.httpUrl!), { headers: { authorization: `Bearer ${h.full}`, "x-opencode-directory": h.project } })
  expect((await get(inWorktree)).status).toBe(200)
  expect((await get(inWorktree, "/message")).status).toBe(200)
  const refused = await get(inOther)
  expect(refused.status).toBeGreaterThanOrEqual(400)
  expect(JSON.stringify(await refused.json())).toContain(other)
  // Writing still needs the session's own workspace.
  const write = await h.call({ type: "user.submit", sessionId: inWorktree, text: "hi", attachments: [] })
  expect(write.status).toBeGreaterThanOrEqual(400)
  expect(JSON.stringify(write.body)).toContain(worktree)
})

test("a project the daemon knows lists its sessions over HTTP even when it is not a registered workspace; other routes and unknown folders stay refused", async () => {
  const h = await boot()
  const known = realpathSync(tempDir()), unknown = realpathSync(tempDir())
  const id = ids("session")
  h.daemon.store.createSession({ id, directory: known, title: "a chat", origin: "cli" } as never)
  const at = (route: string, directory: string, method = "GET") => fetch(new URL(route, h.daemon.httpUrl!), { method, headers: { authorization: `Bearer ${h.full}`, "x-opencode-directory": directory } })
  const listed = await at("/session", known)
  expect(listed.status).toBe(200)
  expect((await listed.json() as Array<{ id: string }>).map((session) => session.id)).toContain(id)
  expect((await at("/session", unknown)).status).toBe(403)
  expect((await at("/session", known, "DELETE")).status).not.toBe(200)
  expect((await at("/file?path=.", known)).status).toBe(403)
})

test("an ACP agent's own chats: listed, read and resumed for the machine's own user, refused to read-only tokens and tunnels", async () => {
  const dir = tempDir(), project = realpathSync(tempDir())
  const full = remoteTokens(dir).create({ name: "full" }).token
  const observer = remoteTokens(dir).create({ name: "observer", readOnly: true }).token
  const asked: string[] = []
  const daemon = await startDaemon({
    dir, defaultDirectory: project, socketPath: path.join(dir, "mendd.sock"), http: { enabled: true, port: 0 }, extensionsEnabled: false, log: () => {},
    info: { engine: "native", model: "gpt-6-luna" }, models: { selectable: true, defaults: { model: "gpt-6-luna" }, list: () => [...NATIVE, ...BOTS] },
    acpChats: {
      known: (agent) => agent === "hermes-helper",
      list: async ({ agent, cursor }) => { asked.push(`list:${agent}:${cursor ?? ""}`); return { supported: true, chats: [{ id: "chat-1", title: "Old chat", cwd: project, updatedAt: 5 }] } },
      read: async ({ chatId }) => ({ supported: true, truncated: false, messages: [{ role: "user", text: `hello ${chatId}` }] }),
    },
    engine: () => ({ async runTurn() { return { status: "ok" } }, needsCompaction: () => false, compact: async () => ({ status: "ok" }) }) as unknown as EnginePort,
  })
  cleanup.push(() => daemon.stop())
  const clientId = ids("client")
  const local = { [LOCAL_KEY_HEADER]: readFileSync(path.join(dir, LOCAL_KEY_FILE), "utf8").trim() }
  const call = async (input: Record<string, unknown>, token = full, headers: Record<string, string> = {}) => {
    const response = await fetch(new URL("/command", daemon.httpUrl!), { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...local, ...headers }, body: JSON.stringify({ id: ids("command"), clientId, ...input }) })
    return { status: response.status, body: (await response.json()) as Record<string, any> }
  }
  const listed = await call({ type: "acp.chats", operation: "list", agent: "hermes-helper" })
  expect(listed.body).toMatchObject({ supported: true, chats: [{ id: "chat-1", title: "Old chat" }] })
  expect((await call({ type: "acp.chats", operation: "read", agent: "hermes-helper", chatId: "chat-1" })).body.messages).toEqual([{ role: "user", text: "hello chat-1" }])
  expect((await call({ type: "acp.chats", operation: "list", agent: "nobody" })).status).toBe(400)
  expect((await call({ type: "acp.chats", operation: "list", agent: "hermes-helper" }, observer)).status).toBe(403)
  expect((await call({ type: "acp.chats", operation: "list", agent: "hermes-helper" }, full, { "x-forwarded-for": "203.0.113.9" })).status).toBe(403)
  expect((await call({ type: "acp.chats", operation: "list", agent: "hermes-helper" }, full, { [LOCAL_KEY_HEADER]: "" })).status).toBe(403)
  const resumed = await call({ type: "acp.chats", operation: "resume", agent: "hermes-helper", chatId: "chat-1", directory: project })
  expect(resumed.status).toBe(200)
  const sessionId = resumed.body.sessionId as string
  expect(daemon.store.sessionModel(sessionId as never)?.model).toBe("acp:hermes-helper")
  expect(daemon.store.engineBindings.get(sessionId as never, "acp:hermes-helper")).toBe("chat-1")
  expect(asked).toEqual(["list:hermes-helper:"])
})

test("an approval in a session nobody has open is rejected after the unattended timeout and the turn ends; the setting 0 keeps it waiting", async () => {
  const { createUnattendedRequests } = await import("../src/unattended-requests")
  const resolved: Array<{ requestId: string; decision: { kind: string; reason?: string } }> = []
  let attended = false, minutes = 0.0005
  const requests = createUnattendedRequests({ minutes: () => minutes, isChild: (id) => id === ("ses_child" as never), attended: () => attended, resolve: async ({ requestId, decision }) => { resolved.push({ requestId, decision }) } })
  cleanup.push(() => requests.stop())
  const ask = (sessionId: string, requestId: string, extra: object = {}) => requests.observe({ type: "server.request", sessionId, requestId, turnId: "turn_1", kind: "approval", title: "Run ls", detail: "", ...extra } as never)
  ask("ses_a", "req_unattended")
  ask("ses_child", "req_child") // a child's approval is the child-approvals module's
  ask("ses_a", "req_plan", { planReview: {} })
  ask("ses_a", "req_answered")
  requests.observe({ type: "server.request.resolved", sessionId: "ses_a", requestId: "req_answered", resolution: "answered" } as never)
  await Bun.sleep(120)
  expect(resolved.map((entry) => entry.requestId)).toEqual(["req_unattended"])
  expect(resolved[0]!.decision).toMatchObject({ kind: "deny", reason: expect.stringContaining("No one was attached") })
  // Someone has the session open: it keeps waiting, then is rejected once they leave.
  attended = true
  ask("ses_b", "req_watched")
  await Bun.sleep(120)
  expect(resolved.map((entry) => entry.requestId)).toEqual(["req_unattended"])
  attended = false
  await Bun.sleep(120)
  expect(resolved.map((entry) => entry.requestId)).toEqual(["req_unattended", "req_watched"])
  // A finished turn takes its waiting requests with it, and 0 never rejects.
  ask("ses_c", "req_done")
  requests.observe({ type: "turn.cancelled", sessionId: "ses_c" } as never)
  minutes = 0
  ask("ses_d", "req_never")
  await Bun.sleep(120)
  expect(resolved).toHaveLength(2)
  expect(requests.pending()).toBe(0)
})
