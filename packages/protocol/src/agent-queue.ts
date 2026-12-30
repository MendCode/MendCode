import { z } from "zod"
import { SessionId } from "./ids"

export const MAX_ASSIGNMENT_BYTES = 96 * 1024
const taskId = z.string().min(1).refine(id => !!id.trim() && !id.includes("\0"))
export const AgentQueueInput = z.strictObject({
  id: taskId,
  root: SessionId,
  parent: SessionId,
  arrival: z.int().nonnegative(),
  urgent: z.boolean().default(false),
  dependsOn: taskId.array().default([]).transform(ids => [...new Set(ids)].sort()),
  assignment: z.string().refine(text => Buffer.byteLength(text) <= MAX_ASSIGNMENT_BYTES, "assignment limit"),
})
export type AgentQueueInput = z.input<typeof AgentQueueInput>
export type AgentQueueState = "waiting" | "claimed" | "sent" | "done" | "failed" | "cancelled" | "doubtful"
export type AgentQueueLease = { id: string; generation: number; token: string }
export type AgentQueueClaim = AgentQueueLease & {
  root: SessionId
  parent: SessionId
  assignment: string
  mustRecheckParentPermissions: true
}
export const AgentQueueEpoch = z.strictObject({
  root: SessionId, parent: SessionId, rootEpoch: z.int().nonnegative(), parentEpoch: z.int().nonnegative(),
})
export type AgentQueueEpoch = z.infer<typeof AgentQueueEpoch>
