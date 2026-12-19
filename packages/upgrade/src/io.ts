import { chmod, copyFile, lstat, mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { verifyProvenance } from "./provenance"
import { UpgradeError } from "./errors"
import type { UpgradeFs, UpgradePorts } from "./ports"
import { DOWNLOAD_TIMEOUT_MS, FETCH_TIMEOUT_MS, GITHUB_API, MAX_DOWNLOAD_BYTES, MAX_JSON_BYTES, PRIVATE_REPO_HINT, SMOKE_KILL_GRACE_MS, SMOKE_TIMEOUT_MS, TOKEN_ENVS } from "./settings"

const HEADERS = { accept: "application/vnd.github+json, application/octet-stream", "user-agent": "mendcode-upgrade" }

/** Reads a response body up to `limit` bytes; a bigger body is refused, not buffered. */
async function readBody(response: Response, limit: number, what: string) {
  const declared = Number(response.headers.get("content-length") ?? 0)
  if (declared > limit) throw new UpgradeError("network", `${what} is larger than ${limit} bytes`)
  const reader = response.body?.getReader()
  if (!reader) return new Uint8Array(await response.arrayBuffer())
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > limit) {
      await reader.cancel()
      throw new UpgradeError("network", `${what} is larger than ${limit} bytes`)
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/** How a client without a token or with one reads GitHub; injected so tests never reach the network. */
export type GithubAccess = { fetch: typeof fetch; token: () => Promise<string | undefined>; /** Waits between attempts; tests pass an instant one. */ sleep?: (ms: number) => Promise<unknown> }

const TOKEN_SHAPE = /^[A-Za-z0-9_.-]{20,255}$/
const GITHUB_API_HOST = new URL(GITHUB_API).host

/** `GH_TOKEN`, then `GITHUB_TOKEN`, then `gh auth token`; a value that does not look like a token is ignored. */
export async function findGithubToken(env: Record<string, string | undefined> = process.env, runGh: () => Promise<string> = ghAuthToken) {
  for (const name of TOKEN_ENVS) {
    const value = env[name]?.trim()
    if (value && TOKEN_SHAPE.test(value)) return value
  }
  const value = await runGh().catch(() => "")
  return TOKEN_SHAPE.test(value.trim()) ? value.trim() : undefined
}

/** One lookup serves the several requests of an upgrade; a long-lived daemon asks again after a minute. */
function rememberedToken(ttlMs = 60_000) {
  let found: { at: number; token: Promise<string | undefined> } | undefined
  return () => {
    if (!found || Date.now() - found.at > ttlMs) found = { at: Date.now(), token: findGithubToken() }
    return found.token
  }
}

async function ghAuthToken() {
  const child = Bun.spawn(["gh", "auth", "token"], { stdin: "ignore", stdout: "pipe", stderr: "ignore" })
  const timeout = setTimeout(() => child.kill(), 10_000)
  try {
    const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
    return code === 0 ? text : ""
  } finally { clearTimeout(timeout) }
}

/**
 * One GET. The token goes to api.github.com only: an API asset URL answers with a redirect to a signed storage URL, which is
 * followed without the token, so the credential never reaches another host.
 */
export async function get(url: string, timeoutMs: number, limit: number, access: GithubAccess) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await getOnce(url, timeoutMs, limit, access)
    } catch (error) {
      if (attempt >= ATTEMPTS || !transient(error)) throw explained(url, error)
      await (access.sleep ?? Bun.sleep)(RETRY_DELAY_MS * 2 ** (attempt - 1))
    }
  }
}

/** Tries a request this many times before it fails: a dropped connection or a busy server is not the end of an update. */
const ATTEMPTS = 3
const RETRY_DELAY_MS = 1000
const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504])
class Transient extends UpgradeError {}
/** A network failure, a timeout or a server that answered "try again"; refusals (404, a bad URL, a body too large) are final. */
const transient = (error: unknown) => error instanceof Transient || !(error instanceof UpgradeError)

/** What the person reads: the host and the likely cause, not a bare "fetch failed". */
function explained(url: string, error: unknown) {
  if (error instanceof UpgradeError) return error
  const host = new URL(url).host
  const reason = error instanceof Error ? (error.name === "TimeoutError" || error.name === "AbortError" ? "timed out" : error.message) : String(error)
  return new UpgradeError("network", `cannot reach ${host} (${reason}); check the network connection and try again`)
}

/** GitHub's answer to a client over its limit: the time it opens again, and the way to a higher limit. */
function rateLimited(response: Response, token: boolean) {
  if (![403, 429].includes(response.status) || response.headers.get("x-ratelimit-remaining") !== "0") return undefined
  const reset = Number(response.headers.get("x-ratelimit-reset"))
  const until = Number.isFinite(reset) && reset > 0 ? ` until ${new Date(reset * 1000).toLocaleTimeString()}` : ""
  return new UpgradeError("network", `GitHub's request limit is used up${until}${token ? "" : "; signing in with `gh auth login` (or setting GH_TOKEN) raises it"}`)
}

async function getOnce(url: string, timeoutMs: number, limit: number, access: GithubAccess) {
  if (!url.startsWith("https://")) throw new UpgradeError("network", `refusing a non-https URL: ${url}`)
  const token = new URL(url).host === GITHUB_API_HOST ? await access.token() : undefined
  const headers: Record<string, string> = { ...HEADERS, ...(token ? { authorization: `Bearer ${token}` } : {}) }
  if (/\/releases\/assets\/\d+$/.test(url)) headers.accept = "application/octet-stream"
  let response = await access.fetch(url, { headers, redirect: token ? "manual" : "follow", signal: AbortSignal.timeout(timeoutMs) })
  if (token && response.status >= 300 && response.status < 400) {
    const location = response.headers.get("location") ?? ""
    if (!location.startsWith("https://")) throw new UpgradeError("network", `${url} redirected to a non-https location`)
    response = await access.fetch(location, { headers: { ...HEADERS, accept: "application/octet-stream" }, redirect: "follow", signal: AbortSignal.timeout(timeoutMs) })
  }
  if (!response.ok) {
    const limited = rateLimited(response, !!token)
    if (limited) throw limited
    if (RETRY_STATUS.has(response.status)) throw new Transient("network", `${url} answered ${response.status}`)
    const hint = [401, 403, 404].includes(response.status) && new URL(url).host === GITHUB_API_HOST ? token ? "; the token cannot read this repository (it needs read access to its contents)" : `; ${PRIVATE_REPO_HINT}` : ""
    throw new UpgradeError("network", `${url} answered ${response.status}${hint}`)
  }
  return readBody(response, limit, url)
}

export const nodeFs: UpgradeFs = {
  readBytes: (file) => readFile(file),
  lock: async (dir, name = "upgrade.lock") => {
    await mkdir(dir, { recursive: true })
    for (const relative of ["bin", "bin/mendcode", "bin/mendcode.prev", "bin/mendcode.new", "upgrade.json", "upgrade.json.tmp", "upgrade-recovery.json", "upgrade-recovery.json.tmp"]) {
      const entry = await lstat(path.join(dir, relative)).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; return undefined })
      if (entry?.isSymbolicLink()) throw new UpgradeError("bad-data-dir", "updater paths cannot be symbolic links")
    }
    const file = path.join(dir, name)
    const handle = await open(file, "wx", 0o600).catch(() => { throw new UpgradeError("busy", `another update/channel operation owns ${name}; verify its owner before recovering it`) })
    await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: Date.now() }))
    return async () => { await handle.close(); await rm(file, { force: true }) }
  },
  mkdir: async (dir) => void (await mkdir(dir, { recursive: true })),
  writeFile: (file, bytes) => writeFile(file, bytes),
  chmod: (file, mode) => chmod(file, mode),
  rename: (from, to) => rename(from, to),
  copyFile: (from, to) => copyFile(from, to),
  exists: (file) =>
    stat(file).then(
      () => true,
      () => false,
    ),
  remove: (file) => rm(file, { force: true }),
  readText: (file) =>
    readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined
      throw error
    }),
}

/**
 * Starts the staged program with `--version` (it prints and exits before any data directory or daemon is touched) so a download that
 * cannot run on this machine, whatever its checksum, is refused before it replaces the working one.
 */
export async function smokeRun(file: string, timeoutMs = SMOKE_TIMEOUT_MS, graceMs = SMOKE_KILL_GRACE_MS) {
  let child: ReturnType<typeof Bun.spawn>
  try {
    child = Bun.spawn([file, "--version"], { stdin: "ignore", stdout: "ignore", stderr: "pipe" })
  } catch (error) {
    throw new UpgradeError("smoke", `the downloaded program cannot be started (${error instanceof Error ? error.message : String(error)}); the installed one was not replaced`)
  }
  // The deadline ends the wait itself: a program that ignores SIGTERM is killed, and one that left a child holding its pipes open cannot keep the read going.
  const timers: Array<ReturnType<typeof setTimeout>> = []
  const ended = new Promise<never>((_, reject) => {
    timers.push(setTimeout(() => {
      child.kill()
      timers.push(setTimeout(() => {
        child.kill("SIGKILL")
        reject(new UpgradeError("smoke", `the downloaded program does not start on this machine (it did not finish within ${Math.round(timeoutMs / 1000)}s and was killed); the installed one was not replaced`))
      }, graceMs))
    }, timeoutMs))
  })
  try {
    const [stderr, code] = await Promise.race([Promise.all([new Response(child.stderr as ReadableStream).text(), child.exited]), ended])
    if (code !== 0) throw new UpgradeError("smoke", `the downloaded program does not start on this machine (exit ${code}${stderr.trim() ? `: ${stderr.trim().split("\n")[0]!.slice(0, 200)}` : ""}); the installed one was not replaced`)
  } finally { for (const timer of timers) clearTimeout(timer) }
}

/** The real ports: GitHub over HTTPS (with the user's token when there is one) and the local filesystem. */
export function createNodePorts(access: GithubAccess = { fetch, token: rememberedToken() }): UpgradePorts {
  return {
    fetchJson: async (url) => JSON.parse(new TextDecoder().decode(await get(url, FETCH_TIMEOUT_MS, MAX_JSON_BYTES, access))),
    // With a token the API endpoint of the asset is used (the only link a private repository serves); without one, the public link.
    download: async (url, maxBytes = MAX_DOWNLOAD_BYTES, apiUrl) => get((apiUrl && await access.token()) ? apiUrl : url, DOWNLOAD_TIMEOUT_MS, Math.min(maxBytes, MAX_DOWNLOAD_BYTES), access),
    fs: nodeFs,
    now: Date.now,
    smoke: smokeRun,
    verifyProvenance,
  }
}
