import { expect, test } from "bun:test"
import { layoutAttachments, type BlobRef } from "@mendcode/protocol"
import { createSessionActor } from "../src/session-actor"
import { createHarness, createManualEngine, flush } from "./helpers"

/** A message may quote a token (`[a.txt]`) before the place its own file stands: whatever is put before the message, the file stays there. */

const QUOTED = "> see [a.txt]\nuse [a.txt] here"
const ref = (seed: string): BlobRef => ({ sha256: seed.repeat(64), bytes: 3, mime: "text/plain", label: "[a.txt]", at: QUOTED.indexOf("[a.txt] here") + 7 })
/** The text right before each file, as an engine lays the message out. */
const before = (text: string, refs: readonly BlobRef[]) => layoutAttachments(text, refs)!.flatMap((part, index, all) => "ref" in part ? [(all[index - 1] as { text: string }).text.slice(-11)] : [])

function setup() {
  const h = createHarness()
  const manual = createManualEngine()
  const sessionId = h.ids("session")
  const actor = createSessionActor({ sessionId, clock: h.clock, scope: h.root.child("session"), engine: manual.engine, sink: h.sink, ids: h.ids, cancelGraceMs: 1_000 })
  const command = (more: Record<string, unknown>) => actor.handle({ id: h.ids("command"), clientId: h.ids("client"), sessionId, ...more } as never)
  const submit = (text: string, attachments: BlobRef[] = []) => command({ type: "user.submit", text, attachments })
  const shown = () => h.events.flatMap((event) => event.type === "item.completed" && event.attachments ? [before(event.text!, event.attachments)] : [])
  return { actor, manual, command, submit, shown, h }
}

test("notices put before a message do not move its file to a quoted token", async () => {
  const s = setup()
  await s.submit("first")
  await s.command({ type: "turn.cancel", turnId: s.actor.snapshot().turnId })
  await flush()
  await s.actor.notify("[background task bg_1 exited 0]", undefined, false, "steer", true)
  await flush()
  await s.submit(QUOTED, [ref("1")])
  await flush()
  const { text, attachments } = s.manual.last().input
  expect(text).toStartWith("[while the session was stopped")
  expect(before(text, attachments)).toEqual(["use [a.txt]"])
  // The chat shows the message without the notices: there the place is the one it was written with.
  expect(s.shown()).toEqual([["use [a.txt]"]])
})

test("messages queued together keep each file in its own", async () => {
  const s = setup()
  await s.submit("first")
  await s.submit(QUOTED, [ref("1")])
  await s.submit(QUOTED, [ref("2")])
  s.manual.last().finish()
  await flush()
  const { text, attachments } = s.manual.last().input
  expect(text).toBe(`${QUOTED}\n\n${QUOTED}`)
  expect(before(text, attachments)).toEqual(["use [a.txt]", "use [a.txt]"])
  expect(s.shown()).toEqual([["use [a.txt]"], ["use [a.txt]"]])
})
