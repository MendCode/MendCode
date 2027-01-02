import { z } from "zod"
import { SessionId } from "./ids"
import { lazySchema } from "./lazy"

export const MAX_HUDDLE_DETAIL = 8_000
export const MAX_HUDDLE_SUMMARY = 256
export const MAX_HUDDLE_MEMBERS = 100
export const MAX_HUDDLE_MENTIONS = 100
export const MAX_HUDDLE_RESOURCE = 4_096
export const MAX_HUDDLE_RESERVATIONS = 100

export const HuddleId = lazySchema(() => z.string().uuid().brand<"huddle">())
export type HuddleId = z.infer<typeof HuddleId>
export const HuddleKind = lazySchema(() => z.enum(["note", "decision", "correction", "blocker"]))
export type HuddleKind = z.infer<typeof HuddleKind>
export const HuddlePost = lazySchema(() => z.strictObject({
  summary: z.string().max(MAX_HUDDLE_SUMMARY).refine((s) => !/[\r\n\u2028\u2029]/.test(s)).optional(),
  detail: z.string().max(MAX_HUDDLE_DETAIL).refine((s) => s.trim().length > 0),
  kind: HuddleKind.default("note"),
  replyTo: z.number().int().positive().safe().optional(),
  mentions: z.array(SessionId).max(MAX_HUDDLE_MENTIONS).default([]),
}))
export type HuddlePost = z.input<typeof HuddlePost>
export const HuddleResource = lazySchema(() => z.strictObject({ kind: z.enum(["task", "path"]), key: z.string().min(1).max(MAX_HUDDLE_RESOURCE) }))
export type HuddleResource = z.infer<typeof HuddleResource>
export const HuddleMessage = lazySchema(() => z.strictObject({ room: HuddleId, number: z.number().int().positive().safe(), author: z.union([SessionId, z.literal("user")]), summary: z.string().max(MAX_HUDDLE_SUMMARY).optional(), detail: z.string().max(MAX_HUDDLE_DETAIL), kind: HuddleKind, replyTo: z.number().int().positive().safe().optional(), mentions: z.array(SessionId).max(MAX_HUDDLE_MENTIONS) }))
export type HuddleMessage = z.infer<typeof HuddleMessage>
export type HuddleReservation = HuddleResource & { holder: z.infer<typeof SessionId> }
export type HuddleReceipt = string
export type HuddleDelivery = { text: string; receipt: HuddleReceipt; more: boolean; notice?: string; requiredBytes?: number }
export type HuddleFailure = { ok: false; reason: "invalid" | "limit" | "unavailable" | "not_found" | "invalid_receipt" | "reserved" | "correction"; message: string }
export type HuddleResult<T = object> = ({ ok: true } & T) | HuddleFailure
