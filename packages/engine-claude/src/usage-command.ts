import { realClock, type Clock } from "@mendcode/kernel"
import { claudeArgs, controlRequest, controlResponse, userMessage, type ClaudeMessage } from "./protocol"
import { spawnClaude, type ClaudeTransport } from "./transport"

const DEFAULT_TIMEOUT_MS = 60_000

export type ClaudeUsageRead = {
  cwd: string
  bin?: string
  clock?: Clock
  timeoutMs?: number
  signal?: AbortSignal
  transportFactory?(input: { args: string[]; cwd: string }): ClaudeTransport
}

/**
 * Claude Code's own `/usage` page as text, from a throwaway `claude` process. `/usage` is answered by Claude Code itself (its answer
 * comes from the `<synthetic>` model, no turn, no cost): it reads the subscription's windows with Claude Code's own login, so no
 * credential of Claude Code's is ever read here and no quota is spent. A Claude Code that does not list the command when it starts is sent
 * nothing; one that still answers from a real model is stopped at its first answer, and the read fails.
 */
export async function readClaudeUsage(options: ClaudeUsageRead): Promise<string> {
  const clock = options.clock ?? realClock
  // The same quiet process as the quota probe: no tools, no saved session, the user's hooks and MCP servers off.
  const args = [...claudeArgs({ model: "haiku", permission: "plan" }), "--tools", "", "--no-session-persistence", "--strict-mcp-config", "--settings", JSON.stringify({ disableAllHooks: true })]
  const transport = options.transportFactory?.({ args, cwd: options.cwd }) ?? spawnClaude({ bin: options.bin ?? "claude", args, cwd: options.cwd })
  let failure: Error | undefined
  let text = ""
  const timer = clock.setTimer(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, () => {
    failure = new Error("[CLAUDE]: /usage timed out")
    transport.close()
  })
  const abort = () => { failure ??= new Error("[CLAUDE]: /usage was cancelled"); transport.close() }
  options.signal?.addEventListener("abort", abort, { once: true })
  try {
    transport.write(controlRequest("mend-usage-1", { subtype: "initialize" }))
    let sent = false
    for await (const line of transport.lines) {
      let message: ClaudeMessage
      try { message = JSON.parse(line) } catch { continue }
      if (message.type === "control_response" && !sent) {
        // Nothing is sent to a Claude Code that does not list the command: it would go to a model and spend quota.
        const commands = (message as { response?: { response?: { commands?: unknown } } }).response?.response?.commands
        if (!Array.isArray(commands) || !commands.some((command) => command?.name === "usage")) {
          failure = new Error("[CLAUDE]: this Claude Code has no /usage command")
          break
        }
        sent = true
        // As a command: plain user text is split so that a leading `/` never runs one.
        transport.write(userMessage([{ type: "text", text: "/usage" }], undefined, true))
      } else if (message.type === "assistant") {
        if (message.message?.model !== "<synthetic>") {
          failure = new Error("[CLAUDE]: this Claude Code has no /usage command")
          break
        }
        for (const part of message.message?.content ?? []) if (part?.type === "text" && typeof part.text === "string") text += part.text
      } else if (message.type === "control_request") {
        transport.write(controlResponse(message.request_id, { behavior: "deny", message: "Reading /usage runs nothing." }))
      } else if (message.type === "result") {
        if (!text && typeof message.result === "string") text = message.result
        break
      }
    }
  } finally {
    timer.cancel()
    options.signal?.removeEventListener("abort", abort)
    transport.close()
  }
  if (failure) throw failure
  if (!text.trim()) {
    const tail = transport.stderrTail().trim().split("\n").at(-1)?.slice(0, 160)
    throw new Error(`[CLAUDE]: /usage answered nothing${tail ? ` (${tail})` : ""}`)
  }
  return text
}
