import { readFile } from "node:fs/promises"
import { join } from "node:path"

/**
 * The bots of a Hermes whose work lives in the user's cloud account (docs/agents.md "Hermes bots"). `hermes acp --cloud-pair` leaves
 * `cloud-link.json` in the Hermes root: the account's address and a device token with a narrow, revocable scope. With it, a chat with a
 * bot (`hermes -p <bot> acp`) already runs there, so the list is read from there too: the profiles on this disk are only an old copy.
 *
 * The link is read for each request and kept nowhere: the token goes out in one header, only to the address beside it, never through a
 * redirect, and no error names it. Loaded by the first bot list that finds a link.
 */
export type CloudLink = { url: string; token: string }

/** What a bot does now, as its own office counts it. */
export type CloudWork = { title?: string; since?: number; reason?: string }

const LINK_FILE = "cloud-link.json"
const TOKEN = /^vdt_[\x21-\x7e]+$/
/** An answer from a far, busy server takes seconds; nothing on screen waits for it. */
export const CLOUD_TIMEOUT_MS = 25_000

/** The Hermes root a home belongs to: a profile's own folder is `<root>/profiles/<name>`. */
export const hermesRoot = (home: string) => home.replace(/[\\/]+$/, "").replace(/[\\/]profiles[\\/][^\\/]+$/, "")

/** The saved link of a Hermes root, or undefined when there is none or it is not one Hermes itself would use (https, or http to this machine). */
export async function cloudLink(home: string): Promise<CloudLink | undefined> {
  try {
    const saved = JSON.parse(await readFile(join(hermesRoot(home), LINK_FILE), "utf8")) as { url?: unknown; device_token?: unknown }
    if (typeof saved.url !== "string" || typeof saved.device_token !== "string" || !TOKEN.test(saved.device_token)) return undefined
    const url = new URL(saved.url)
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    if (url.username || url.password || (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))) return undefined
    return { url: `${url.origin}${url.pathname.replace(/\/+$/, "")}`, token: saved.device_token }
  } catch {
    return undefined
  }
}

/** The cloud answered, but not with this: 404 is a server without that route, 401 and 403 a link it no longer accepts. */
export class CloudRefusal extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

export async function cloudGet<T>(request: typeof fetch, link: CloudLink, path: string): Promise<T> {
  let response: Response
  try {
    response = await request(`${link.url}${path}`, { headers: { Authorization: `Bearer ${link.token}` }, redirect: "error", signal: AbortSignal.timeout(CLOUD_TIMEOUT_MS) })
  } catch {
    throw new Error("[HERMES]: the cloud account of this Hermes does not answer; its bots show as offline until it does")
  }
  if (response.status === 401 || response.status === 403) throw new CloudRefusal(response.status, `[HERMES]: the cloud account refused this computer's link (${response.status}); check it with hermes acp --cloud-status`)
  if (!response.ok) throw new CloudRefusal(response.status, `[HERMES]: the cloud account answered ${response.status} to ${path.split("?")[0]}`)
  try { return (await response.json()) as T } catch { throw new Error("[HERMES]: the cloud account did not answer with a bot list") }
}

/** Who works right now, by profile. Undefined when that Hermes has no office to ask (the sessions' own mark decides then). */
export async function cloudWork(request: typeof fetch, link: CloudLink): Promise<Map<string, CloudWork> | undefined> {
  let answer: { bots?: unknown }
  try {
    answer = await cloudGet(request, link, "/api/plugins/company/chats/waiting")
  } catch (error) {
    if (error instanceof CloudRefusal && error.status !== 401) return undefined
    throw error
  }
  if (!answer || typeof answer.bots !== "object" || answer.bots === null) return undefined
  const work = new Map<string, CloudWork>()
  for (const [profile, entry] of Object.entries(answer.bots as Record<string, { title?: unknown; since?: unknown; reason?: unknown } | null>)) {
    work.set(profile, {
      ...(typeof entry?.title === "string" && entry.title.trim() ? { title: entry.title } : {}),
      ...(typeof entry?.since === "number" && entry.since > 0 ? { since: Math.round(entry.since * 1000) } : {}),
      ...(typeof entry?.reason === "string" ? { reason: entry.reason } : {}),
    })
  }
  return work
}

/** Runs `work` over `items`, `width` at a time: many bots never become many requests at once. */
export async function inTurns<T>(items: readonly T[], width: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => { while (next < items.length) await work(items[next++]!) }))
}
