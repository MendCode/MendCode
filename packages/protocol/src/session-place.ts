import { z } from "zod"
import { SessionId } from "./ids"
import { lazySchema } from "./lazy"

/**
 * Where a chat stands in the lists: in the `list`, waiting in `later` (snoozed), or `tucked` away (archived, the same `archivedAt`).
 * `until` goes with `later`: when the chat comes back by itself (epoch ms); null or absent, it waits until it is brought back.
 */
export const SessionPlaceItem = lazySchema(() => z.strictObject({
  sessionId: SessionId,
  place: z.enum(["list", "later", "tucked"]),
  until: z.number().int().positive().nullable().optional(),
  /** The chat it went away with, which brings it back too. In `moved`, so that the undo ties them again; with `family` it is not needed. */
  by: SessionId.optional(),
}))
export type SessionPlaceItem = z.infer<typeof SessionPlaceItem>

/** The snooze a chat carries while it waits in Later. `until: null` has no hour. */
export const SessionLater = lazySchema(() => z.strictObject({ until: z.number().int().positive().nullable() }))
export type SessionLater = z.infer<typeof SessionLater>

/**
 * Ack of `session.place`: `moved` is every chat that changed place with the place it had, so sending it back as `items` (with
 * `family: false`) undoes the command. `working` counts the sessions of those families, sub-agents too, that go on working;
 * `waiting`, the ones that already waited for an answer from the person: only a new question brings a family back.
 */
export type SessionPlaceResult = { moved: SessionPlaceItem[]; working: number; waiting: number }
