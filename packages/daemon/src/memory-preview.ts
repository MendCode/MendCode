import path from "node:path"
import { redactSecrets, type MemoryEntry } from "@mendcode/protocol"
import type { Settings } from "@mendcode/protocol"
import { createMemorySelector } from "@mendcode/engine-native"
import type { Store } from "@mendcode/store"
import { memorySettings } from "./memory-config"

/**
 * What a request would inject from memory, as the model would see it: the entries that pass the caps and the prompt block, with secrets
 * redacted. It reads the same memories the live selector reads (this area, this project) and writes nothing.
 */
export function memoryPreview(input: { store: Store; profile(directory: string): string; now(): number }, directory: string, args: { query?: string | undefined; mode?: "request" | "after-compaction" | "manual" | undefined; provider?: string | undefined; model?: string | undefined }) {
  const settings: Settings = memorySettings(input.store.settings.get(), directory)
  const mode = args.mode ?? "request"
  const cap = mode === "after-compaction" ? settings.memoryGlobalCompactionMaxEntries ?? 50 : settings.memoryMaxEntries ?? 50
  const visible = input.store.memories.list({ directory, profile: input.profile(directory) }).filter((entry: MemoryEntry) => entry.status === "saved" && !entry.details?.action)
  const selector = createMemorySelector({ visible: () => { let count = 0; return visible.filter((entry) => entry.scope !== "user" || ++count <= cap) }, related: ({ prompt, limit }) => input.store.memories.related({ text: prompt, directory, profile: input.profile(directory), limit }), links: (ids) => input.store.memories.links(ids), profile: () => input.store.memoryProfiles.read(input.profile(directory)) }, { now: input.now, settings: () => ({ ...settings, ...(mode === "manual" ? { memoryProjectMaxEntries: settings.memoryMaxEntries ?? 50 } : {}) }) })
  const request = { directory, prompt: args.query ?? "" }
  return { query: request.prompt, mode, providerID: args.provider ?? "generic", modelID: args.model ?? "memory-preview", enabled: settings.memoryEnabled !== false, use: settings.memoryUse === true, entries: selector.select(request).memories.map((entry) => ({ ...entry, text: redactSecrets(entry.text).text })), promptBlock: redactSecrets(selector.block(request)).text }
}

/** Why a session's shell may not inspect `directory`: it reads the memory of its own project only (`own` is that project, unknown for a caller without a session). */
export function inspectRefusal(own: string | undefined, directory: string): string | undefined {
  return own && path.resolve(own) !== path.resolve(directory) ? "[MEMORY]: a session inspects the memory of its own project only" : undefined
}
