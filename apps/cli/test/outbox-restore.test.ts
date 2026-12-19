import { afterEach, expect, test } from "bun:test"
import type { CommandInput, CommandReply } from "@mendcode/client"
import { cleanTemps } from "./session-ui-harness"
import { CODEX, comment, ENTER, key, OPUS, prompt, scene, sentComments, submitted, typeText, type Scene } from "./reply-comments-helpers"

afterEach(cleanTemps)

const HELD = { ok: true, result: { held: true } } as CommandReply
const REFUSED = { ok: false, error: { code: "forbidden", message: "[SYNC]: vps could not be reached for 10 minutes, so this message was not sent" } } as CommandReply
const image = { sha256: "a".repeat(64), mime: "image/png", bytes: 2048 }

async function held(): Promise<{ s: Scene; control: { next: CommandReply }; reconnect(): Promise<void> }> {
  const control = { next: HELD }
  const s = await scene({ width: 120, height: 40 }, { reply: (command: CommandInput) => {
    if (command.type === "user.submit") return control.next
    if (command.type === "attachment.clipboard") return { ok: true, result: { attachment: image, name: "clipboard.png" } } as unknown as CommandReply
    return undefined
  } })
  s.h.app.onConnection("connected")
  return { s, control, reconnect: async () => { s.h.app.onConnection("disconnected"); s.h.app.onConnection("connected"); await Bun.sleep(5) } }
}

test("a held message keeps its comments: the next one goes without them, and refused it comes back with its text, its image and its comments", async () => {
  const { s, control, reconnect } = await held()
  await comment(s, OPUS, "too slow")
  await s.h.app.onKey("\x16")
  await typeText(s, "see the picture")
  const composed = prompt(s)
  await key(s, ENTER)
  expect(sentComments(s)?.comments.map((entry) => entry.text)).toEqual(["too slow"])
  expect(prompt(s)).toBe("")
  // Nothing is left to send: Enter on the empty prompt sends no comment a second time.
  await key(s, ENTER)
  expect(submitted(s)).toHaveLength(1)

  control.next = REFUSED
  await reconnect()
  expect(prompt(s)).toBe(composed)
  control.next = { ok: true, result: { queueId: "q1" } } as CommandReply
  const before = submitted(s).length
  await key(s, ENTER)
  const again = s.h.sentOf("user.submit").at(-1) as unknown as { text: string; attachments: unknown[] }
  expect(submitted(s).length).toBe(before + 1)
  expect(again.text).toContain("too slow")
  expect(again.attachments).toEqual([expect.objectContaining({ sha256: image.sha256 })])
})

test("a refused message whose comments do not fit beside the newer ones drops none: it is kept whole in the prompt history", async () => {
  const { s, control, reconnect } = await held()
  for (let n = 1; n <= 9; n++) await comment(s, OPUS, `held ${n}`)
  await key(s, ENTER)
  await comment(s, CODEX, "the newer one")
  control.next = REFUSED
  await reconnect()
  const kept = s.h.sentOf("prompt.record").map((command) => (command as unknown as { text: string }).text).find((text) => text.includes("held 1"))
  for (let n = 1; n <= 9; n++) expect(kept).toContain(`held ${n}`)
  control.next = { ok: true, result: { queueId: "q1" } } as CommandReply
  await key(s, ENTER)
  expect(sentComments(s, submitted(s).length - 1)?.comments.map((entry) => entry.text)).toEqual(["the newer one"])
})

test("a message written while another is held does not carry the held one's comments, and its own stay when the held one is refused", async () => {
  const { s, control, reconnect } = await held()
  await comment(s, OPUS, "first comment")
  await key(s, ENTER)
  await comment(s, CODEX, "second comment")
  control.next = REFUSED
  await reconnect()
  control.next = { ok: true, result: { queueId: "q1" } } as CommandReply
  await key(s, ENTER)
  expect(sentComments(s, submitted(s).length - 1)?.comments.map((entry) => entry.text)).toEqual(["first comment", "second comment"])
})
