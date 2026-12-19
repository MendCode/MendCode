import { homedir } from "node:os"
import { createRpcPeer, AcpRpcError } from "./rpc"
import { spawnAcp, type AcpTransport } from "./transport"
import { blockText } from "./updates"
import type { AcpAgentConfig } from "./agents"

type Json = Record<string, unknown>

/** One chat an ACP agent keeps itself (`session/list`). */
export type AcpChat = { id: string; title?: string; cwd?: string; updatedAt?: number }
/** One message of such a chat, as the agent replayed it (`session/load`). */
export type AcpChatMessage = { role: "user" | "assistant" | "tool"; text: string }

const METHOD_NOT_FOUND = -32601
const MAX_CHATS = 200
const MAX_MESSAGES = 500
const MAX_TEXT = 8_000
const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value)
const clip = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}...` : text)

/**
 * Reads the chats an ACP agent keeps in its own store, without a MendCode session: a short-lived agent process answers
 * `session/list` (what chats it has) and `session/load` (it replays one chat as updates, which are collected and never kept).
 * Nothing is written to the agent beyond loading a chat it already has. An agent that does not offer the method answers `supported: false`.
 */
export function createAcpHistory(input: { agents: { get(name: string): AcpAgentConfig | undefined }; spawn?: typeof spawnAcp; timeoutMs?: number }) {
  const spawn = input.spawn ?? spawnAcp
  const timeoutMs = input.timeoutMs ?? 20_000

  async function withAgent<T>(agent: string, cwd: string, run: (session: { request(method: string, params: Json): Promise<unknown>; updates: Json[]; capabilities: Json }) => Promise<T>): Promise<T> {
    const config = input.agents.get(agent)
    if (!config) throw new AcpRpcError(`agent "${agent}" is not an ACP agent of this machine`)
    const updates: Json[] = []
    const transport: AcpTransport = spawn({ command: config.command, args: config.args ?? [], env: { ...config.env }, cwd })
    const rpc = createRpcPeer({
      transport,
      handlers: {
        onRequest: async () => { throw new AcpRpcError("method not found", METHOD_NOT_FOUND) },
        onNotification: (method, params) => { if (method === "session/update" && isRecord(params.update) && updates.length < MAX_MESSAGES * 8) updates.push(params.update) },
        onClosed: () => {},
      },
    })
    try {
      const init = (await rpc.request("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "mendcode", title: "MendCode", version: "2" } }, { timeoutMs })) as Json
      const capabilities = isRecord(init?.agentCapabilities) ? init.agentCapabilities : {}
      return await run({ request: (method, params) => rpc.request(method, params, { timeoutMs }), updates, capabilities })
    } finally {
      rpc.close()
      transport.close()
    }
  }

  return {
    async list({ agent, cwd, cursor }: { agent: string; cwd?: string; cursor?: string }): Promise<{ supported: boolean; chats: AcpChat[]; next?: string }> {
      return withAgent(agent, cwd ?? homedir(), async (session) => {
        try {
          const answer = (await session.request("session/list", { ...(cwd ? { cwd } : {}), ...(cursor ? { cursor } : {}) })) as Json
          const chats: AcpChat[] = []
          for (const item of Array.isArray(answer?.sessions) ? answer.sessions : []) {
            if (!isRecord(item) || typeof item.sessionId !== "string" || chats.length >= MAX_CHATS) continue
            const updated = typeof item.updatedAt === "string" ? Date.parse(item.updatedAt) : undefined
            chats.push({ id: item.sessionId, ...(typeof item.title === "string" && item.title ? { title: item.title.slice(0, 200) } : {}), ...(typeof item.cwd === "string" ? { cwd: item.cwd } : {}), ...(updated !== undefined && Number.isFinite(updated) ? { updatedAt: updated } : {}) })
          }
          return { supported: true, chats, ...(typeof answer?.nextCursor === "string" ? { next: answer.nextCursor } : {}) }
        } catch (error) {
          if (error instanceof AcpRpcError && error.code === METHOD_NOT_FOUND) return { supported: false, chats: [] }
          throw error
        }
      })
    },
    async read({ agent, chatId, cwd }: { agent: string; chatId: string; cwd?: string }): Promise<{ supported: boolean; messages: AcpChatMessage[]; truncated: boolean }> {
      const folder = cwd ?? homedir()
      return withAgent(agent, folder, async (session) => {
        if (session.capabilities.loadSession !== true) return { supported: false, messages: [], truncated: false }
        await session.request("session/load", { sessionId: chatId, cwd: folder, mcpServers: [] })
        const messages: AcpChatMessage[] = []
        let truncated = false
        for (const update of session.updates) {
          const kind = update.sessionUpdate
          const role = kind === "user_message_chunk" ? "user" : kind === "agent_message_chunk" ? "assistant" : kind === "tool_call" ? "tool" : undefined
          if (!role) continue
          const text = role === "tool" ? (typeof update.title === "string" ? update.title : "tool") : blockText(update.content)
          const last = messages.at(-1)
          if (role !== "tool" && last?.role === role) last.text = clip(last.text + text)
          else if (messages.length >= MAX_MESSAGES) { truncated = true; break }
          else messages.push({ role, text: clip(text) })
        }
        return { supported: true, messages: messages.filter((message) => message.text.trim()), truncated }
      })
    },
  }
}
export type AcpHistory = ReturnType<typeof createAcpHistory>
