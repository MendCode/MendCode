import { estimateTokens, IMAGE_TOKENS } from "@mendcode/protocol/wire"
import type { RequestProfile } from "@mendcode/protocol"
import type { ModelMessage } from "./provider"

export function attachmentTokens(message: ModelMessage) {
  let tokens = 0
  if (message.role === "user" && message.attachments) for (const ref of message.attachments) {
    if (ref.mime.startsWith("image/")) tokens += IMAGE_TOKENS
    else if (ref.mime === "text/plain") tokens += estimateTokens(ref.bytes)
  }
  return tokens
}

/** Keep the profile text-only. The step check also counts attachments in the same pass. */
export function requestEstimates(system: string, memory: string[], messages: ModelMessage[], tools: unknown[], step?: { estimated: number }): RequestProfile["estimatedTokens"] {
  const memoryChars = memory.filter((text) => text && system.includes(text)).reduce((sum, text) => sum + text.length, 0)
  const chars = (message: ModelMessage) => message.role === "tool" ? message.output.length : message.content.length + (message.role === "assistant" ? JSON.stringify(message.toolCalls).length : 0)
  const estimated = {
    instructions: estimateTokens(Math.max(0, system.length - memoryChars)),
    memory: estimateTokens(memoryChars),
    history: estimateTokens(messages.filter((message) => message.role !== "tool").reduce((sum, message) => {
      if (step) step.estimated += attachmentTokens(message)
      return sum + chars(message)
    }, 0)),
    toolResults: estimateTokens(messages.filter((message) => message.role === "tool").reduce((sum, message) => sum + chars(message), 0)),
    toolSchemas: estimateTokens(JSON.stringify(tools).length),
    media: 0,
  }
  return { ...estimated, total: Object.values(estimated).reduce((sum, value) => sum + value, 0) }
}
