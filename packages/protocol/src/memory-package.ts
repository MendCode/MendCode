import { z } from "zod"
import { lazySchema } from "./lazy"

/** A package's own name: what the user sees on the proposal ("from example-package"). */
export const MemoryPackageName = z.string().trim().regex(/^[a-z0-9][a-z0-9._@/-]{0,63}$/i, "a package name is 1 to 64 letters, digits or . _ @ / -")

/** What a package asks of memory for a task: the task text ranks the memories, the budget cuts them. */
export const MemoryRecallInput = lazySchema(() => z.strictObject({
  task: z.string().max(2_000).optional(),
  /** Most tokens (4 characters each) the answer's memories may take, reasons included. Default 1 500. */
  budgetTokens: z.number().int().min(1).max(8_000).optional(),
}))
export type MemoryRecallInput = z.infer<typeof MemoryRecallInput>

/** One learning a package or an agent proposes. It always lands as a Pending memory; the user decides. */
export const MemoryContributeInput = lazySchema(() => z.strictObject({
  package: MemoryPackageName,
  text: z.string().trim().min(1).max(2_000),
  evidence: z.string().trim().min(1).max(500),
  confidence: z.number().min(0).max(1),
  scope: z.enum(["user", "project"]).optional(),
  category: z.string().trim().min(1).max(64).optional(),
}))
export type MemoryContributeInput = z.infer<typeof MemoryContributeInput>

export type RecalledMemory = { memoryId: string; scope: "user" | "project"; category: string; text: string; pinned: boolean; reason: string }
export type MemoryRecallResult = { memories: RecalledMemory[]; budgetTokens: number; tokens: number; omitted: number; disabled?: true }
export type MemoryContributeResult =
  | { outcome: "pending"; memoryId: string; redacted: number; remaining: number }
  | { outcome: "duplicate"; existing: { id: string; status: "saved" | "pending" | "archived" } }
  | { outcome: "refused"; reason: "disabled" | "session-limit" | "package-limit"; message: string }

/** Pending proposals one session may add through `memory.contribute`, and the pending ones one package may have in a project. */
export const MEMORY_CONTRIBUTIONS_PER_SESSION = 10
export const MEMORY_PENDING_PER_PACKAGE = 30
