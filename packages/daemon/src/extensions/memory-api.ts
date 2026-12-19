import path from "node:path"
import { MemoryContributeInput, MemoryRecallInput, type MemoryContributeResult, type MemoryRecallResult } from "@mendcode/protocol"
import type { DaemonExtensionAPI } from "@mendcode/extension-api"
import type { ExtensionRecord } from "./types"

/** What the daemon lets extensions do to memory: read what applies to a session's project and propose a Pending learning. */
export type ExtensionMemoryPort = {
  directory(sessionId: string): string | undefined
  recall(directory: string, input: MemoryRecallInput): Promise<MemoryRecallResult>
  contribute(sessionId: string, input: MemoryContributeInput): Promise<MemoryContributeResult>
}

type MemoryApi = Pick<DaemonExtensionAPI, "memory">

/**
 * `api.memory`. The package name on a proposal is the extension's own name, never one it passes, so provenance cannot be claimed for
 * someone else. Input is checked with the same schemas as the protocol commands; nothing here throws.
 */
export function createMemoryApi(input: { record: ExtensionRecord; name: string; port: ExtensionMemoryPort | undefined; fail(message: string): void }): MemoryApi {
  const { record, port } = input
  const refuse = (error: string) => { input.fail(error); return { ok: false as const, error } }
  function owner(sessionId: unknown, what: string): { directory: string } | { error: string } {
    if (!port) return { error: `${what}: memory is not available in this daemon` }
    const directory = typeof sessionId === "string" ? port.directory(sessionId) : undefined
    if (!directory) return { error: `${what}: unknown session` }
    if (record.layer === "project" && record.scopeDir !== undefined && path.resolve(directory) !== path.resolve(record.scopeDir)) return { error: `${what}: a project extension acts only on its project's sessions` }
    return { directory }
  }
  return {
    memory: {
      async recall(sessionId, request) {
        const target = owner(sessionId, "memory.recall")
        if ("error" in target) return refuse(target.error)
        const parsed = MemoryRecallInput.safeParse(request ?? {})
        if (!parsed.success) return refuse(`memory.recall: ${parsed.error.issues[0]?.message ?? "invalid input"}`)
        return { ok: true, ...await port!.recall(target.directory, parsed.data) }
      },
      async contribute(sessionId, proposal) {
        const target = owner(sessionId, "memory.contribute")
        if ("error" in target) return refuse(target.error)
        const parsed = MemoryContributeInput.safeParse({ ...(typeof proposal === "object" && proposal !== null ? proposal : {}), package: input.name })
        if (!parsed.success) return refuse(`memory.contribute: ${parsed.error.issues[0]?.path.join(".") || "input"}: ${parsed.error.issues[0]?.message ?? "invalid"}`)
        const result = await port!.contribute(sessionId, parsed.data)
        return result.outcome === "pending" ? { ok: true, outcome: "pending", memoryId: result.memoryId, remaining: result.remaining } : { ok: true, ...result }
      },
    },
  }
}
