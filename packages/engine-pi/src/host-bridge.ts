import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** Where the daemon's loopback tool server is, and its bearer for this session: in pi's environment only (a name with TOKEN in it). */
export const HOST_URL_ENV = "MENDCODE_PI_HOST_URL"
export const HOST_TOKEN_ENV = "MENDCODE_PI_HOST_TOKEN"
/** The names MendCode's tools have inside pi: the same as in Claude Code and Codex, so one text of instructions names them everywhere. */
export const HOST_TOOL_PREFIX = "mcp__mendcode__"
/** The loader that lists the rest of MendCode's tools to the model on request (pi's dynamic tool loading). */
export const HOST_LOADER = `${HOST_TOOL_PREFIX}tools`

/**
 * The extension pi loads with `-e` when the session has MendCode's tools (`harness_tools`). pi has no MCP client, so it asks the
 * daemon's loopback server for the session's tools when it starts and registers each one; a call is that server's `tools/call`, which
 * runs as a call of the running turn with MendCode's approvals and card. The tools the server marks `anthropic/alwaysLoad` (the code
 * graph's lookups, `remember`) are active from the start; the rest stay registered but inactive until the model asks the loader for
 * them, so their schemas cost nothing until used. With no server, or one that does not answer, it registers nothing.
 */
export const HOST_BRIDGE_SOURCE = `const URL_ = process.env.${HOST_URL_ENV}
const TOKEN = process.env.${HOST_TOKEN_ENV}
const PREFIX = ${JSON.stringify(HOST_TOOL_PREFIX)}
const LOADER = ${JSON.stringify(HOST_LOADER)}
let id = 0
async function rpc(method, params, signal) {
  const response = await fetch(URL_, { method: "POST", headers: { authorization: "Bearer " + TOKEN, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }), signal })
  if (!response.ok) throw new Error("MendCode answered " + response.status)
  const body = await response.json()
  if (body.error) throw new Error(String(body.error.message))
  return body.result
}
export default async function (pi) {
  if (!URL_ || !TOKEN) return
  let tools
  try { tools = (await rpc("tools/list", {})).tools ?? [] } catch { return }
  if (!tools.length) return
  const always = new Set(), rest = new Map()
  for (const tool of tools) {
    const name = PREFIX + tool.name
    pi.registerTool({
      name, label: tool.name, description: String(tool.description ?? ""), parameters: tool.inputSchema ?? { type: "object", properties: {} },
      async execute(_toolCallId, params, signal) {
        const result = await rpc("tools/call", { name: tool.name, arguments: params ?? {} }, signal)
        const content = (result.content ?? []).map((part) => part.type === "image" ? { type: "image", data: part.data, mimeType: part.mimeType } : { type: "text", text: String(part.text ?? "") })
        if (result.isError) throw new Error(content.filter((part) => part.type === "text").map((part) => part.text).join("\\n") || "MendCode tool failed")
        return { content, details: {} }
      },
    })
    if (tool._meta && tool._meta["anthropic/alwaysLoad"] === true) always.add(name)
    else rest.set(name, (tool.name + " " + String(tool.description ?? "")).toLowerCase())
  }
  if (rest.size) pi.registerTool({
    name: LOADER, label: "MendCode tools",
    description: "Loads more of MendCode's tools by name or by what they do: " + [...rest.keys()].map((name) => name.slice(PREFIX.length)).join(", ") + ".",
    parameters: { type: "object", properties: { query: { type: "string", description: "Tool names or words for what you need" } }, required: ["query"] },
    async execute(_toolCallId, params) {
      const words = String(params?.query ?? "").toLowerCase().split(/[^a-z0-9_]+/).filter(Boolean)
      const found = [...rest].filter(([name, text]) => words.some((word) => name === word || name.endsWith("__" + word) || text.includes(word))).map(([name]) => name).slice(0, 8)
      const active = pi.getActiveTools()
      pi.setActiveTools([...new Set([...active, ...found])])
      return { content: [{ type: "text", text: found.length ? "Loaded: " + found.join(", ") : "No MendCode tool matches: " + params?.query }], details: {} }
    },
  })
  pi.on("session_start", () => {
    const active = pi.getActiveTools().filter((name) => !rest.has(name))
    pi.setActiveTools([...new Set([...active, ...always, ...(rest.size ? [LOADER] : [])])])
  })
}
`

/** Writes the bridge to a private temporary directory; `remove` deletes it. */
export function writeHostBridge(): { path: string; remove(): void } {
  const dir = mkdtempSync(join(tmpdir(), "mendcode-pi-"))
  const path = join(dir, "mendcode-tools.ts")
  writeFileSync(path, HOST_BRIDGE_SOURCE, { mode: 0o600 })
  return { path, remove: () => rmSync(dir, { recursive: true, force: true }) }
}
