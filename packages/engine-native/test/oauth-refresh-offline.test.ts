import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import type { EngineEvent, TurnInput } from "@mendcode/kernel"
import { createIdFactory } from "@mendcode/protocol"
import { CHATGPT_AUTH_FILE, createChatgptAuth } from "../src/chatgpt-auth"
import { createCopilotAuth } from "../src/github-copilot-auth"
import { createNativeEngine, createResponsesProvider, memoryHistory, RetryableProviderError } from "../src"

const ids = createIdFactory()
const ISSUER = "https://auth.example"
const ACCESS = "fixture-access-never-print"
const REFRESH = "fixture-refresh-never-print"
const cleanups: (() => void)[] = []
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup() })

/** What Bun's fetch throws when the machine has no route to the host (Wi-Fi switching networks). */
const unreachable = () => Object.assign(new Error("Unable to connect. Is the computer able to access the url?"), { code: "ConnectionRefused" })
const dnsFailure = () => Object.assign(new Error("getaddrinfo ENOTFOUND auth.example"), { code: "ENOTFOUND" })
const timedOut = () => new DOMException("The operation timed out.", "TimeoutError")

type TokenEndpoint = (body: URLSearchParams) => Response | Promise<Response>

function tempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "mendcode-oauth-offline-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A ChatGPT login whose access token has expired, so the next request refreshes it at `endpoint`. */
function expiredChatgpt(endpoint: TokenEndpoint, route: "plan" | "codex" = "plan") {
  let now = 1_800_000_000_000
  const refreshes: URLSearchParams[] = []
  const dir = tempDir()
  const auth = createChatgptAuth({
    dir, issuer: ISSUER, now: () => now, ...(route === "codex" ? { clientId: "fixture-client" } : {}),
    fetch: async (_url, init) => { const body = new URLSearchParams(String(init?.body)); refreshes.push(body); return endpoint(body) },
  })
  cleanups.push(() => auth.stop())
  // A Sign in with ChatGPT login is only made by the browser flow; its saved shape is written directly here.
  if (route === "plan") writeFileSync(path.join(dir, CHATGPT_AUTH_FILE), JSON.stringify({ route: "plan", access: ACCESS, refresh: REFRESH, account: "fixture-subject", expiresAt: now, clientId: "fixture-issued-client", scopes: ["openid"] }), { mode: 0o600 })
  else auth.setCredential({ access: ACCESS, refresh: REFRESH, expires: now + 3_600_000, accountId: "fixture-account" })
  now += 3_600_000
  return { auth, refreshes }
}

const renewed = () => Response.json({ access_token: "renewed-access", refresh_token: "rotated-refresh", id_token: "x.e30.y", expires_in: 3600, scope: "openid" })

async function failure(promise: Promise<unknown>) {
  try { await promise } catch (error) { return error as Error }
  throw new Error("expected a failure")
}

for (const route of ["plan", "codex"] as const) describe(`${route} login: an OAuth refresh that cannot reach the token endpoint is a network wait, not a failed login`, () => {
  for (const [name, cause] of [["no route", unreachable], ["DNS", dnsFailure], ["timeout", timedOut]] as const) {
    test(`${name}: a retryable network failure; the login is kept and the next refresh succeeds`, async () => {
      let offline = true
      const { auth } = expiredChatgpt(() => { if (offline) throw cause(); return renewed() }, route)
      const error = await failure(auth.headers())
      expect(error).toBeInstanceOf(RetryableProviderError)
      expect((error as RetryableProviderError).kind).toBe("network")
      expect(error.message).not.toMatch(/log in again|sign in again/)
      expect(auth.status()).toMatchObject({ source: "v2", state: "expired" })
      expect(auth.status().error).toBeUndefined()
      offline = false
      expect(await auth.headers()).toMatchObject({ authorization: "Bearer renewed-access" })
    })
  }

  test("a server failure or rate limit is retried too, and keeps the login", async () => {
    for (const status of [429, 500, 503]) {
      const { auth } = expiredChatgpt(() => new Response(null, { status }), route)
      const error = await failure(auth.headers())
      expect(error).toBeInstanceOf(RetryableProviderError)
      expect((error as RetryableProviderError).kind).toBe("transient")
      expect(auth.status().source).toBe("v2")
    }
  })

  test("invalid_grant is a real rejection: the turn fails and says to sign in again", async () => {
    const { auth } = expiredChatgpt(() => Response.json({ error: "invalid_grant", error_description: REFRESH }, { status: 400 }), route)
    const error = await failure(auth.headers())
    expect(error).not.toBeInstanceOf(RetryableProviderError)
    expect(error.message).toMatch(/sign in again|log in again/)
    expect(error.message).not.toContain(REFRESH)
  })

  test("401 and 403 from the token endpoint are real rejections", async () => {
    for (const status of [401, 403]) {
      const { auth } = expiredChatgpt(() => new Response(null, { status }), route)
      const error = await failure(auth.headers())
      expect(error).not.toBeInstanceOf(RetryableProviderError)
      expect(error.message).toMatch(/sign in again|log in again/)
    }
  })
})

describe("a native turn whose ChatGPT refresh fails offline waits for the network and continues", () => {
  function turn() {
    const events: EngineEvent[] = []
    const input: TurnInput = {
      permissionMode: () => "ask", setPermissionMode: () => {}, sessionId: ids("session"), turnId: ids("turn"), text: "go", attachments: [],
      signal: new AbortController().signal, newItemId: () => ids("item"), emit: (event) => void events.push(event), ask: async () => ({ kind: "deny" }),
    }
    return { input, events }
  }
  const answer = () => new Response(`event: x\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "back online" })}\n\nevent: x\ndata: ${JSON.stringify({ type: "response.completed", response: {} })}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } })

  function engineFor(endpoint: TokenEndpoint) {
    const { auth, refreshes } = expiredChatgpt(endpoint, "plan")
    const provider = createResponsesProvider({ id: "chatgpt", model: "gpt-test", baseUrl: "https://api.example/v1", headers: () => auth.headers(), fetch: async () => answer() })
    const probes: number[] = []
    const engine = createNativeEngine({ provider: { ...provider, probe: async () => { probes.push(1); return true } }, tools: [], history: memoryHistory(), cwdFor: () => "/repo", system: () => "sys", compactionPrompt: "summarize", sleep: async () => {}, watchWake: () => () => {} })
    return { engine, refreshes, probes }
  }

  test("the token endpoint drops twice, then answers: the turn finishes with the answer, shown as offline meanwhile", async () => {
    let drops = 2
    const { engine, refreshes } = engineFor(() => { if (drops-- > 0) throw unreachable(); return renewed() })
    const { input, events } = turn()
    expect(await engine.runTurn(input)).toEqual({ status: "ok" })
    expect(refreshes).toHaveLength(3)
    const retries = events.filter((event) => event.type === "retrying")
    expect(retries).toHaveLength(2)
    expect(retries.every((event) => (event as { offline?: boolean }).offline === true)).toBe(true)
    expect(events.filter((event) => event.type === "item.delta").map((event) => (event as { text: string }).text).join("")).toBe("back online")
  })

  test("invalid_grant ends the turn once, with the sign-in message", async () => {
    const { engine, refreshes } = engineFor(() => Response.json({ error: "invalid_grant" }, { status: 400 }))
    const { input, events } = turn()
    const outcome = await engine.runTurn(input)
    expect(outcome).toMatchObject({ status: "error", code: "provider_error" })
    expect((outcome as { message: string }).message).toMatch(/log in again|sign in again/)
    expect(refreshes).toHaveLength(1)
    expect(events.filter((event) => event.type === "retrying")).toHaveLength(0)
  })
})

describe("GitHub Copilot's refresh shares the rule", () => {
  function expiredCopilot(endpoint: () => Response) {
    let now = 1_800_000_000_000
    const auth = createCopilotAuth({ dir: tempDir(), clientId: "fixture-client", now: () => now, fetch: async () => endpoint() })
    cleanups.push(() => auth.stop())
    auth.setCredential({ access: ACCESS, refresh: REFRESH, expires: now + 3_600_000 })
    now += 3_600_000
    return auth
  }

  test("a refresh that cannot reach GitHub is a network wait and keeps the login; it succeeds once online", async () => {
    let offline = true
    const auth = expiredCopilot(() => { if (offline) throw unreachable(); return Response.json({ access_token: "renewed-access", refresh_token: "rotated-refresh", expires_in: 3600 }) })
    const error = await failure(auth.tokenForRequest())
    expect(error).toBeInstanceOf(RetryableProviderError)
    expect((error as RetryableProviderError).kind).toBe("network")
    offline = false
    expect(await auth.tokenForRequest()).toBe("renewed-access")
  })

  test("a refused refresh token still asks to log in again", async () => {
    const auth = expiredCopilot(() => Response.json({ error: "bad_refresh_token" }))
    const error = await failure(auth.tokenForRequest())
    expect(error).not.toBeInstanceOf(RetryableProviderError)
    expect(error.message).toContain("log in again")
  })
})
