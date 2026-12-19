import { estimateTokens } from "@mendcode/protocol/wire"
import { redactSecrets, type Settings } from "@mendcode/protocol"
import type { ToolResult } from "@mendcode/tools"
import { filterToolOutput } from "./output-filters"

/** Tool chunks can split credentials. Release complete lines, retaining an unfinished private-key block. */
export function redactedToolStream(limit: number) {
  let pending = ""
  let stopped = false
  const unfinishedKey = (text: string) => {
    const begin = /-----BEGIN (?:[A-Z0-9]+ ){0,3}PRIVATE KEY(?: BLOCK)?-----/g
    for (const match of text.matchAll(begin)) {
      const end = match[0].replace("BEGIN", "END")
      if (!text.includes(end, match.index! + match[0].length)) return match.index!
    }
    return -1
  }
  return {
    push(chunk: string): string {
      if (stopped) return ""
      if (pending.length + chunk.length > limit) {
        pending = ""
        stopped = true
        return "\n[Live output paused; full result when done]\n"
      }
      pending += chunk
      let cut = pending.lastIndexOf("\n") + 1
      const key = unfinishedKey(pending)
      if (key >= 0) cut = Math.min(cut, key)
      const text = pending.slice(0, cut)
      pending = pending.slice(cut)
      return redactSecrets(text).text
    },
    flush(): string {
      const key = unfinishedKey(pending)
      const text = key < 0 ? pending : `${pending.slice(0, key)}[redacted:private-key]`
      pending = ""
      return redactSecrets(text).text
    },
  }
}

/** UTF-8 preview bounded by both configured limits; never splits a character. */
export function limitToolOutput(result: ToolResult, limits: Settings["tool_output"]): ToolResult {
  const maxLines = limits?.max_lines ?? 2000
  const maxBytes = limits?.max_bytes ?? 51200
  if (result.output.split("\n").length <= maxLines && Buffer.byteLength(result.output) <= maxBytes) return result
  const prefix = result.output.split("\n").slice(0, maxLines).join("\n")
  const bytes = Buffer.from(prefix)
  let end = Math.min(bytes.length, maxBytes)
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--
  return { ...result, output: bytes.subarray(0, end).toString("utf8"), truncated: true }
}

/** Estimated header the engine puts above a filtered result (a path is about 80 chars). */
const FILTER_HEADER_CHARS = 150

/**
 * Condenses a command result (colour codes, passing tests, repeats, git hints, grouped hits) when `tool_output.filters` is on. The original
 * text is saved first and its path is the first line of the result, so nothing is lost; without a saved copy the result is returned
 * untouched (undefined). `meta.savedTokens` and `meta.filter` feed the `/usage` tally.
 */
export async function condenseCommandOutput(input: { result: ToolResult; tool: string; args: unknown; limits: Settings["tool_output"]; save: ((text: string, complete: boolean) => Promise<{ path: string; complete: boolean }>) | undefined }): Promise<ToolResult | undefined> {
  const { result, limits, save } = input
  const command = (input.args as { command?: unknown } | null)?.command
  if (!limits?.filters || !save || typeof command !== "string") return undefined
  const filtered = filterToolOutput({ tool: input.tool, command, isError: result.isError, output: result.output, headerChars: FILTER_HEADER_CHARS })
  if (!filtered) return undefined
  const saved = await save(result.output, !result.truncated).catch(() => undefined)
  if (!saved) return undefined
  // The model never receives more than the output limits allow, so the saving is measured between what it would have been shown
  // with and without the filter, not against a raw output of any size (a megabyte of colour codes would otherwise count as a megabyte).
  const shown = (text: string) => limitToolOutput({ ...result, output: text }, limits).output.length
  const savedTokens = estimateTokens(Math.max(0, shown(result.output) - shown(filtered.output) - FILTER_HEADER_CHARS))
  const header = `[filtered ${filtered.filter}: ${filtered.before} → ${filtered.after} lines${savedTokens > 0 ? `, ~${savedTokens} tokens saved` : ""}. ${saved.complete ? "Full output" : "Output excerpt"}: ${saved.path}]`
  return { ...result, output: `${header}\n${filtered.output}`, meta: { ...result.meta, outputPath: saved.path, outputComplete: saved.complete, ...(savedTokens > 0 ? { savedTokens, filter: filtered.filter } : { filter: filtered.filter }) } }
}
