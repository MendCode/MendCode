import { lookup } from "node:dns/promises"
import { isIP } from "node:net"
import { isPrivateAddress } from "./tools/webfetch"

const MAX_REDIRECTS = 3

/** Hosts that are this machine or a private network: an emoji or pack is never fetched from them. */
export function privateHost(host: string): boolean {
  const name = host.replace(/^\[|\]$/g, "").toLowerCase()
  if (name === "localhost" || name.endsWith(".localhost") || name.endsWith(".local") || name.endsWith(".internal")) return true
  return isIP(name) !== 0 && isPrivateAddress(name)
}

/** The URL if it is one this may fetch: https, a public host, no credentials. */
export function checkUrl(text: string): URL {
  let url: URL
  try { url = new URL(text) } catch { throw new TypeError(`[EMOJI]: ${text.slice(0, 80)} is not a URL`) }
  if (url.protocol !== "https:") throw new TypeError("[EMOJI]: only https URLs are fetched")
  if (url.username || url.password) throw new TypeError("[EMOJI]: a URL with a login is not fetched")
  if (privateHost(url.hostname)) throw new TypeError("[EMOJI]: a URL on this machine or a private network is not fetched")
  return url
}

export type Resolve = (host: string) => Promise<ReadonlyArray<{ address: string; family: number }>>

/** The addresses of `host`, IPv4 first; refused when any of them is this machine or a private network. A lookup takes no signal of its own, so the wait for it ends with `signal`. */
export async function publicAddresses(host: string, resolve: Resolve = (name) => lookup(name, { all: true }), signal?: AbortSignal): Promise<string[]> {
  const bare = host.replace(/^\[|\]$/g, "")
  const found = isIP(bare) ? [{ address: bare, family: isIP(bare) }] : await (signal ? beforeAbort(resolve(bare), signal) : resolve(bare))
  if (!found.length) throw new Error(`[EMOJI]: ${host} has no address`)
  if (found.some(({ address }) => isPrivateAddress(address))) throw new TypeError(`[EMOJI]: ${host} is on this machine or a private network, so it is not fetched`)
  return [...found].sort((a, b) => a.family - b.family).map(({ address }) => address)
}

function beforeAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason)
    if (signal.aborted) stop()
    else signal.addEventListener("abort", stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop))
  })
}

/** Connects to an address that was checked, not to whatever the name says a moment later; the certificate is still the name's. */
async function fetchPinned(url: string, init: Parameters<Fetcher>[1]): Promise<Response> {
  const { host, hostname } = new URL(url)
  let failed: unknown
  for (const address of await publicAddresses(hostname, undefined, init.signal)) {
    const at = new URL(url)
    at.hostname = address.includes(":") ? `[${address}]` : address
    try { return await fetch(at, { ...init, headers: { ...init.headers, host }, tls: { serverName: hostname } } as BunFetchRequestInit) } catch (error) { failed = error; init.signal.throwIfAborted() }
  }
  throw failed
}

export type Fetcher = (url: string, init: { redirect: "manual"; signal: AbortSignal; headers: Record<string, string> }) => Promise<Response>

/**
 * The bytes of an https URL, at most `maxBytes`, whose content type is one of `types` (a prefix match, parameters ignored). A redirect
 * is followed by hand, and only to another https URL on a public host. The body is counted as it streams and cut off at the limit.
 */
export async function fetchBytes(input: { url: string; maxBytes: number; types: readonly string[]; fetcher?: Fetcher; timeoutMs?: number }): Promise<Uint8Array> {
  const fetcher: Fetcher = input.fetcher ?? fetchPinned
  let url = checkUrl(input.url)
  const signal = AbortSignal.timeout(input.timeoutMs ?? 15_000)
  for (let hop = 0; ; hop++) {
    const response = await fetcher(url.href, { redirect: "manual", signal, headers: { accept: input.types.join(", "), "user-agent": "mendcode-emoji" } })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location")
      if (!location || hop >= MAX_REDIRECTS) throw new RangeError("[EMOJI]: too many redirects")
      url = checkUrl(new URL(location, url).href)
      continue
    }
    if (!response.ok) throw new Error(`[EMOJI]: ${url.host} answered ${response.status}`)
    const type = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase()
    if (!input.types.some((allowed) => type === allowed)) throw new TypeError(`[EMOJI]: ${url.host} sent ${type || "no content type"}, expected ${input.types.join(", ")}`)
    const length = Number(response.headers.get("content-length"))
    if (Number.isFinite(length) && length > input.maxBytes) throw new RangeError(`[EMOJI]: the download is ${Math.ceil(length / 1024)} KB, the limit is ${Math.floor(input.maxBytes / 1024)} KB`)
    const chunks: Uint8Array[] = []
    let total = 0
    const reader = response.body?.getReader()
    if (!reader) throw new Error("[EMOJI]: the answer has no body")
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > input.maxBytes) { await reader.cancel(); throw new RangeError(`[EMOJI]: the download is over ${Math.floor(input.maxBytes / 1024)} KB`) }
      chunks.push(value)
    }
    return Buffer.concat(chunks)
  }
}

export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const
export const ZIP_TYPES = ["application/zip", "application/x-zip-compressed", "application/octet-stream"] as const
