import type { SessionId } from "@mendcode/protocol"
import { loopbackPort } from "@mendcode/protocol/loopback"
import { forwardedChats } from "./ports-lazy"
import { forwardedUrl, parsePortsCommand, portsText, PORTS_USAGE, type PortsListing } from "../../view/ports"
import type { AppContext } from "./context"

/**
 * `/ports` and the click on a loopback link of a chat the hub runs (docs/sync.md, "Ports of a hub chat"): the daemon forwards the hub's port to this
 * machine's loopback through its authenticated sync connection, for as long as this terminal stays connected and on the chat. Loaded by the first use.
 */
export function createPorts(ctx: AppContext) {
  const { state, input, say, fail, requestFrame } = ctx
  const hubOf = (sessionId: string) => [...state.sessions, ...state.paletteSessions].find((listed) => listed.sessionId === sessionId)?.hub
  const reason = (message: string) => message.replace(/^\[[A-Z]+\]:\s*/, "")

  async function ask(op: "list" | "open" | "close", port?: number, sessionId = state.sessionId) {
    return input.send({ type: "sync.control", input: { action: "ports", op, sessionId: sessionId as SessionId, ...(port ? { port } : {}) } } as never)
  }

  /** Forwards `port` of the chat on screen and answers the local port, or says why not; undefined too when that chat was left meanwhile. */
  async function forward(port: number): Promise<number | undefined> {
    const sessionId = state.sessionId
    const reply = await ask("open", port, sessionId)
    const left = state.sessionId !== sessionId
    if (!reply.ok) { if (!left) fail(`not forwarded: ${reason(reply.error.message)}`); return undefined }
    const result = reply.result as { localPort: number; hub: string; reused?: boolean }
    // The forward belongs to the chat that asked. One left while the hub answered had nothing to close yet, so it is closed now.
    if (left) { void ask("close", port, sessionId).catch(() => undefined); return undefined }
    forwardedChats.add(sessionId)
    if (!result.reused) say(`${result.hub}:${port} -> localhost:${result.localPort}`, "success")
    requestFrame()
    return result.localPort
  }

  return {
    /** A click on `url` in a hub chat: forward its port, then open the address on this machine. */
    async click(url: string): Promise<void> {
      const port = loopbackPort(url)
      if (port === undefined) return
      const local = await forward(port)
      if (local === undefined) return
      const opened = await input.send({ type: "url.open", url: forwardedUrl(url, local) })
      if (!opened.ok) fail(`not opened: ${opened.error.message}`)
    },
    async command(text: string): Promise<boolean> {
      const parsed = parsePortsCommand(text)
      if (!parsed) return false
      if (parsed.op === "usage") { say(PORTS_USAGE, "warning"); return true }
      const hub = hubOf(state.sessionId)
      if (!hub) { say("this chat runs on this machine: its localhost is yours, nothing to forward"); return true }
      if (parsed.op === "open") { await forward(parsed.port); return true }
      if (parsed.op === "close") {
        const sessionId = state.sessionId
        const reply = await ask("close", parsed.port, sessionId)
        if (!reply.ok) { fail(reason(reply.error.message)); return true }
        const closed = (reply.result as { closed?: number } | undefined)?.closed ?? 0
        if (parsed.port === undefined) forwardedChats.delete(sessionId)
        say(closed ? `closed ${closed} forward${closed === 1 ? "" : "s"}` : "no forward was open")
        requestFrame()
        return true
      }
      const reply = await ask("list")
      if (!reply.ok) { fail(reason(reply.error.message)); return true }
      say(portsText(reply.result as unknown as PortsListing))
      return true
    },
    /** The chat was left: its forwards end. */
    leave(sessionId: string) {
      if (!forwardedChats.delete(sessionId)) return
      void input.send({ type: "sync.control", input: { action: "ports", op: "close", sessionId: sessionId as SessionId } } as never).catch(() => undefined)
    },
  }
}
export type Ports = ReturnType<typeof createPorts>
