import { afterEach, expect, test } from "bun:test"
import { createSettingsPageState, SETTINGS_GROUPS, settingsPageKey } from "../src/view/settings-page"
import { renderQueuePanel } from "../src/view/queue-panel"
import { createTranscript } from "../src/view/transcript"
import { sessionHuman } from "../src/session-output"
import { textWidth } from "../src/view/wrap"
import { b51Harness } from "./b51-harness"
import { appHarness, cleanTemps, ids, NOW } from "./session-ui-harness"

afterEach(cleanTemps)

test("/queue Tab only completes; Enter persists an explicit mode and live changes update the panel", async () => {
  const h = b51Harness()
  await h.type("/que\t")
  expect(h.app.editor.text).toBe("/queue ")
  expect(h.sentOf("settings.set")).toHaveLength(0)
  await h.type("after-tools\r")
  expect(h.sentOf("settings.set")).toEqual([{ type: "settings.set", patch: { queue: { mode: "after-tools" } } }])
  expect(h.text().join("\n")).toContain("After tools")
  await h.type("/queue after-turn\r")
  expect(h.sentOf("settings.set")).toHaveLength(1)
  expect(h.text().join("\n")).toContain("usage: /queue")
  h.app.onGlobal({ type: "settings.changed", gseq: 2, at: NOW, settings: { queue: { mode: "immediate" } } })
  expect(h.text().join("\n")).toContain("Sending")
})

test("/queue reads daemon state and a failed write reports the actual error", async () => {
  const h = appHarness({ reply: (command) => command.type === "settings.get" ? { ok: true, result: { settings: { queue: { mode: "after-tools" } } } } : command.type === "settings.set" ? { ok: false, error: { code: "invalid_command", message: "Queue change rejected" } } : undefined })
  await h.type("/queue\r")
  // Bare /queue opens the manager, whose header shows the daemon's policy.
  expect(h.text().join("\n")).toContain("queue: after-tools")
  await h.app.onKey("\x1b")
  await h.type("/queue immediate\r")
  expect(h.text().join("\n")).toContain("Queue change rejected")
})

test("/settings cycles queue policy without changing prior row order", () => {
  const row = SETTINGS_GROUPS.flatMap((group) => group.rows).findIndex((row) => row.id === "queue")
  const state = { ...createSettingsPageState(), row }
  const values = { settings: {}, theme: "mend", view: "balanced", reducedMotion: false }
  expect(settingsPageKey(state, "\x1b[C", values, { themes: ["mend"] }).action).toEqual({ type: "set", patch: { queue: { mode: "after-tools" } } })
  expect(settingsPageKey(state, "\x1b[D", values, { themes: ["mend"] }).action).toEqual({ type: "set", patch: { queue: { mode: "immediate" } } })
})

for (const [width, height] of [[60, 20], [100, 30], [160, 45], [180, 50], [220, 60]]) test(`queue panel and chip coordinates fit ${width}x${height}`, async () => {
  const h = b51Harness(width, height, "after-tools", true)
  h.app.render()
  const rows = h.text()
  expect(rows).toHaveLength(height)
  expect(rows.every((line) => textWidth(line) <= width && !/[\x00-\x1f]/.test(line))).toBe(true)
  expect(rows.join("\n")).toContain("Held")
  expect(rows.join("\n")).toContain("$ git status")
  const at = rows.findIndex((row) => row.includes("↗ Send"))
  expect(at).toBeGreaterThan(0)
  const col = rows[at]!.indexOf("Send")
  await h.app.onKey(`\x1b[<0;${col + 1};${at + 1}M`)
  expect(h.sentOf("queue.promote").at(-1)).toMatchObject({ queueId: h.first })
  await h.app.onKey("\x0b")
  expect(h.sentOf("queue.remove").at(-1)).toMatchObject({ queueId: h.last })
})

test("la cola integra controles en los bordes y separa la respuesta del mensaje", () => {
  expect(renderQueuePanel({ width: 100, previews: [], held: false })).toEqual({ rows: [] })
  const panel = renderQueuePanel({ width: 100, previews: ["first", "second", "third", "fourth"], held: false })
  const rows = panel.rows.map((line) => line.map((span) => span.text).join(""))
  expect(rows.at(-1)).toContain("ctrl+k drop last")
  expect(rows[0]).toContain("╭─ 4 queued · After response ")
  expect(rows[0]).toContain("↗ Send now  ctrl+s")
  expect(rows[1]).toContain("1. first")
  expect(rows).toHaveLength(6)
  expect(rows.join("\n")).toContain("+1 more")
  expect(panel.sendChip?.row).toBe(rows.findIndex((row) => row.includes("↗ Send")))
  const compact = renderQueuePanel({ width: 90, previews: ["message ".repeat(30)], replies: new Map([[0, "answer ".repeat(50)]]), held: false })
  // The message keeps one row; its answer takes up to four and says there is more.
  expect(compact.rows).toHaveLength(7)
  expect(compact.rows[5]!.map(span => span.text).join("")).toContain("answer…")
  expect(compact.rows[2]!.map(span => span.text).join("")).toContain("│    ↳ answer")
})

test("a held queue names what held it: a cancel, a daemon restart or an interruption", () => {
  const title = (heldBy?: "cancel" | "restart" | "interrupt") => renderQueuePanel({ width: 100, previews: ["next"], held: true, ...(heldBy ? { heldBy } : {}) }).rows.map((line) => line.map((span) => span.text).join("")).join("\n")
  expect(title("cancel")).toContain("1 queued · Held since your cancel")
  expect(title("restart")).toContain("1 queued · Held since the restart")
  expect(title("interrupt")).toContain("1 queued · Held since the interruption")
  expect(title()).toContain("1 queued · Held")
  expect(title()).not.toContain("your cancel")
})

test("the transcript remembers what stopped the last turn, for the held queue's label", () => {
  const transcript = createTranscript()
  const base = { sessionId: "ses_a", at: 1 } as const
  transcript.apply({ ...base, seq: 1, type: "turn.started", turnId: "trn_1", queueId: "que_1" } as never)
  transcript.apply({ ...base, seq: 2, type: "turn.interrupted", turnId: "trn_1", reason: "restart", cause: "daemon_shutdown" } as never)
  expect(transcript.lastStop).toBe("restart")
  transcript.apply({ ...base, seq: 3, type: "turn.started", turnId: "trn_2", queueId: "que_2" } as never)
  transcript.apply({ ...base, seq: 4, type: "turn.cancelled", turnId: "trn_2" } as never)
  expect(transcript.lastStop).toBe("cancel")
  transcript.apply({ ...base, seq: 5, type: "turn.started", turnId: "trn_3", queueId: "que_3" } as never)
  transcript.apply({ ...base, seq: 6, type: "turn.completed", turnId: "trn_3" } as never)
  expect(transcript.lastStop).toBeUndefined()
})

test("session inspect prints a held queue as held with what waits, never as running", () => {
  const session = { sessionId: "ses_a", title: "ui", directory: "/work/app", updatedAt: 0, queued: 2, state: "queued", permission: "ask" }
  const line = (status: string) => sessionHuman({ ...session, status } as never).split("\n")[1]
  expect(line("held")).toBe("State: held (2 queued; no turn is running; the queue waits for the user to send it)")
  expect(line("running")).toBe("State: running")
})

test("a queue held by another session's interrupt names that session, not the user", () => {
  const title = (heldBySession?: string) => renderQueuePanel({ width: 100, previews: ["next"], held: true, heldBy: "cancel", ...(heldBySession !== undefined ? { heldBySession } : {}) }).rows.map((line) => line.map((span) => span.text).join("")).join("\n")
  expect(title("api  review")).toContain("1 queued · Held since the cancel by session api review")
  expect(title("api")).not.toContain("your cancel")
  expect(title()).toContain("1 queued · Held since your cancel")
  expect(title("x".repeat(80))).not.toContain("x".repeat(40))

  const transcript = createTranscript()
  const base = { sessionId: "ses_a", at: 1 } as const
  transcript.apply({ ...base, seq: 1, type: "turn.started", turnId: "trn_1", queueId: "que_1" } as never)
  transcript.apply({ ...base, seq: 2, type: "turn.cancelled", turnId: "trn_1", by: "user", cancelledBy: { sessionId: "ses_b", title: "api" } } as never)
  expect([transcript.lastStop, transcript.lastStopBy]).toEqual(["cancel", "api"])
  // The user's own cancel afterwards is theirs again.
  transcript.apply({ ...base, seq: 3, type: "turn.started", turnId: "trn_2", queueId: "que_2" } as never)
  transcript.apply({ ...base, seq: 4, type: "turn.cancelled", turnId: "trn_2", by: "user" } as never)
  expect([transcript.lastStop, transcript.lastStopBy]).toEqual(["cancel", undefined])
})

test("the daemon's internal notices for the agent are neither listed nor counted in the queue panel, and carry no send or steering badge", async () => {
  const h = b51Harness(100, 30, "after-tools")
  const notice = "Internal notification. A session you started is blocked waiting for the user's approval: - ses_a"
  h.chat.emit({ type: "queue.changed", queue: [
    { queueId: ids("queue"), preview: notice, attachments: 0, kind: "notice", delivery: "steer" },
    { queueId: h.first, preview: "Also check cancellation before sending the next prompt", attachments: 0 },
  ] })
  const mixed = h.text().join("\n")
  expect(mixed).toContain("1 queued · After tools")
  expect(mixed).toContain("Also check cancellation")
  expect(mixed).not.toContain("Internal notification")
  expect(mixed).not.toContain("STEERING")
  h.chat.emit({ type: "queue.changed", queue: [{ queueId: ids("queue"), preview: notice, attachments: 0, kind: "notice", delivery: "steer" }] })
  const alone = h.text().join("\n")
  expect(alone).toContain("1 notice for the agent")
  expect(alone).not.toContain("Internal notification")
  expect(alone).not.toContain("Send")
  expect(alone).not.toContain("queued ·")
  const rows = renderQueuePanel({ width: 80, previews: [notice, notice], held: false, internal: new Set([0, 1]) }).rows
  expect(rows).toHaveLength(1)
  expect(rows[0]!.map((span) => span.text).join("")).toContain("2 notices for the agent")
})

test("send now, drop last and edit last act on the messages the queue panel shows, never on a hidden internal notice", async () => {
  const notice = "Internal notification. A session you started is blocked waiting for the user's approval: - ses_a"
  const h = b51Harness(100, 30, "after-tools")
  const before = ids("queue"), message = ids("queue"), after = ids("queue")
  h.chat.emit({ type: "queue.changed", queue: [
    { queueId: before, preview: notice, attachments: 0, kind: "notice" },
    { queueId: message, preview: "Also check cancellation before sending the next prompt", attachments: 0 },
    { queueId: after, preview: notice, attachments: 0, kind: "notice" },
  ] })
  const rows = h.text()
  const at = rows.findIndex((row) => row.includes("↗ Send"))
  expect(rows[at + 1]).toContain("› Also check cancellation")
  await h.app.onKey(`\x1b[<0;${rows[at]!.indexOf("Send") + 1};${at + 1}M`)
  expect(h.sentOf("queue.promote").at(-1)).toMatchObject({ queueId: message })
  await h.app.onKey("\x13")
  expect(h.sentOf("queue.promote").at(-1)).toMatchObject({ queueId: message })
  await h.app.onKey("\x0b")
  expect(h.sentOf("queue.remove").at(-1)).toMatchObject({ queueId: message })
  await h.app.onKey("\x1b[1;3A")
  expect(h.sentOf("queue.remove")).toHaveLength(2)
  expect(h.sentOf("queue.remove").at(-1)).toMatchObject({ queueId: message })
  expect(h.app.editor.text).toBe("Also check cancellation before sending the next prompt")
})

test("send now that races with the daemon taking the message leaves no notice behind", async () => {
  const h = b51Harness(100, 30, "after-tools", false, { ok: false, error: { code: "target_mismatch", message: "[ACTOR]: queued message not found" } })
  h.app.render()
  const rows = h.text()
  const at = rows.findIndex((row) => row.includes("↗ Send"))
  await h.app.onKey(`\x1b[<0;${rows[at]!.indexOf("Send") + 1};${at + 1}M`)
  expect(h.sentOf("queue.promote")).toHaveLength(1)
  await h.app.onKey("\x13")
  expect(h.sentOf("queue.promote")).toHaveLength(2)
  expect(h.text().join("\n")).not.toContain("queued message not found")
})

test("send now still reports a failure other than the message having left the queue", async () => {
  const h = b51Harness(100, 30, "after-tools", false, { ok: false, error: { code: "invalid_command", message: "[DAEMON]: queue is busy" } })
  await h.app.onKey("\x13")
  expect(h.text().join("\n")).toContain("queue is busy")
})

test("a message the engine already holds is shown as delivered: no drop or edit hint, no request, and a plain reason instead of a raw error", async () => {
  const h = b51Harness(120, 30, "after-tools")
  const handed = ids("queue")
  h.chat.emit({ type: "queue.changed", queue: [{ queueId: handed, preview: "No, use the other branch", attachments: 0, delivery: "steer", handed: true }] })
  const shown = h.text().join("\n")
  expect(shown).toContain("Delivered")
  expect(shown).not.toContain("Send now")
  expect(shown).not.toContain("1 queued")
  const panel = renderQueuePanel({ width: 100, previews: ["message"], held: false, handed: new Set([0]) })
  expect(panel.sendChip).toBeUndefined()
  expect(panel.rows[0]?.find(span => span.text === "Delivered")).toEqual({ text: "Delivered", fg: "muted" })
  expect(panel.rows[1]?.map(span => span.text).join("")).not.toContain("Delivered")
  const mixed = renderQueuePanel({ width: 100, previews: ["message", "next"], held: false, handed: new Set([0]) })
  expect(mixed.sendChip).toBeDefined()
  expect(mixed.rows[1]?.map(span => span.text).join("")).toContain("message · Delivered")
  expect(shown).toContain("the model reads it when the tool ends")
  expect(shown).not.toContain("ctrl+k drop")
  expect(shown).not.toContain("edit")
  await h.app.onKey("\x0b")
  await h.app.onKey("\x1b[1;3A")
  expect(h.sentOf("queue.remove")).toHaveLength(0)
  expect(h.app.editor.text).toBe("")
  const after = h.text().join("\n")
  expect(after).toContain("already handed to the model")
  expect(after).not.toContain("queued message not found")
})

test("with a handed message and a plain one queued, drop and edit take the plain one", async () => {
  const h = b51Harness(120, 30, "after-tools")
  const handed = ids("queue"), plain = ids("queue")
  h.chat.emit({ type: "queue.changed", queue: [
    { queueId: handed, preview: "Handed over", attachments: 0, delivery: "steer", handed: true },
    { queueId: plain, preview: "Still queued", attachments: 0 },
  ] })
  await h.app.onKey("\x0b")
  expect(h.sentOf("queue.remove").at(-1)).toMatchObject({ queueId: plain })
})
