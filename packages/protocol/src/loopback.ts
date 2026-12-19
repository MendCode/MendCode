/**
 * Loopback addresses with a port, as an agent writes them (`http://localhost:5173/`, `127.0.0.1:3000`): the one definition the terminal
 * (a link to forward or to check), the device (what `/ports` lists) and the hub (what it agrees to forward) share. Pure; no module loads it
 * until a loopback address is looked at (`@mendcode/protocol/loopback`).
 */

const HOST = "localhost|127\\.0\\.0\\.1|\\[::1\\]|0\\.0\\.0\\.0"
const URL_START = new RegExp(`^https?://(?:${HOST}):(\\d{1,5})(?=[/?#]|$)`, "i")
const MENTION = new RegExp(`(?<![\\w.-])(?:https?://)?(?:${HOST}):(\\d{1,5})(?![\\d])`, "gi")
const HOST_PART = new RegExp(`^(https?://)(?:${HOST})(:\\d{1,5})(?=[/?#]|$)`, "i")

const valid = (port: number) => Number.isInteger(port) && port >= 1 && port <= 65_535

/** The port of an http(s) address on this machine's own loopback (`localhost`, `127.0.0.1`, `[::1]`, `0.0.0.0`) that names one; undefined for any other address. */
export function loopbackPort(url: string): number | undefined {
  const match = URL_START.exec(url)
  if (!match) return undefined
  const port = Number(match[1])
  return valid(port) ? port : undefined
}

/** The same address pointing at `localPort` of this machine (`0.0.0.0` and `[::1]` become `localhost`, which a browser resolves either way). */
export function rewriteLoopback(url: string, localPort: number): string {
  return url.replace(HOST_PART, (_all, scheme: string) => `${scheme}localhost:${localPort}`)
}

/** Every distinct loopback port `text` names, in the order it first does (with or without `http://`). */
export function loopbackPorts(text: string): number[] {
  const out: number[] = []
  if (!text.includes(":")) return out
  for (const match of text.matchAll(MENTION)) {
    const port = Number(match[1])
    if (valid(port) && !out.includes(port)) out.push(port)
  }
  return out
}

/** Whether `text` names that loopback port. */
export const loopbackMentions = (text: string, port: number): boolean => loopbackPorts(text).includes(port)
