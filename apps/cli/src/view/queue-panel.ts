import type { Settings } from "@mendcode/protocol"
import type { Line } from "../ui/theme"
import { keyText, preferChord } from "../ui/key-labels"
import { fit, lineWidth, panelGrid, spread } from "./deck"
import { onColor } from "./panel-box"
import { readableText } from "./reply-comments"
import { truncateEnd } from "./session-list"
import { wrapSpans } from "./markdown-wrap"
import { queuedNotice } from "./pr-notice"
import { HUB_AWAY_QUEUE } from "./hub-away"

export const QUEUE_SHOWN = 3
/** Rows a short answer takes under its message; the whole text stays under it once it is in the chat. */
const REPLY_ROWS = 3
const QUEUED = " QUEUED "
const STEER = " STEERING "
const DELIVERED = " DELIVERED "
const SEND = " ↗ SEND "
const HELD_INDENT = "  "
/** Cells of another session's title in the held label, so the panel's title still fits a narrow terminal. */
const HELD_AUTHOR_WIDTH = 32

/** v1's queued previews and send chip, inside the shared panel grid. Chip coordinates are local to these rows. */
export function renderQueuePanel(input: { width: number; /** Short answers given while the turn runs, by position, and the glyph that leads them. */ replies?: ReadonlyMap<number, string>; lead?: string; /** The chat's hub is out of reach: what waits is sent once it is back. */ away?: boolean; previews: readonly string[]; /** Per-message delivery (steer, wait, next), by position. */ delivery?: ReadonlyArray<"queue" | "steer" | "restart" | undefined>; held: boolean; /** What ended the last turn, which is why a held queue waits. */ heldBy?: "cancel" | "restart" | "interrupt"; /** The title of the session whose interrupt was the cancel; absent when the user cancelled. */ heldBySession?: string; paused?: boolean; mode?: NonNullable<Settings["queue"]>["mode"]; shell?: ReadonlySet<number>; /** Positions that are system notices (a background task ended). */ notices?: ReadonlySet<number>; /** Positions that are the daemon's internal notes for the agent (a child waits for approval): never listed or counted. */ internal?: ReadonlySet<number>; /** Positions the engine already holds (it reads them when its running tool ends): they can no longer be dropped or edited. */ handed?: ReadonlySet<number> }): { rows: Line[]; sendChip?: { row: number; from: number; to: number } } {
  const { width } = input
  if (input.previews.length === 0) return { rows: [] }
  const shown = input.previews.flatMap((preview, index) => (input.internal?.has(index) ? [] : [{ preview, index }]))
  // Only internal notes wait: one dim line, not messages of the user's with send and steering badges.
  if (shown.length === 0) {
    const hidden = input.previews.length
    return { rows: [fit([{ text: `${HELD_INDENT}${hidden} ${hidden === 1 ? "notice" : "notices"} for the agent`, fg: "muted", dim: true }], width)] }
  }
  const previews = shown.map((entry) => entry.preview)
  // Nothing of the user's is waiting, only notices of the session's own background work: one muted line, not a box of messages to send.
  // Held after a cancel they go with the next message; while a turn runs the model reads them at its next step, with nothing to do here.
  if (!input.paused && shown.every((entry) => input.notices?.has(entry.index))) {
    const count = `${previews.length} background ${previews.length === 1 ? "result" : "results"}`
    // Under the transcript's text and over the prompt's rule (two cells in, where the box puts its text), in the longest form that fits whole.
    const forms = (input.held
      ? [`${count} · sent with your next message · ctrl+s sends now · ctrl+k drops`, `${count} · with your next message · ctrl+s sends · ctrl+k drops`, `${count} · with your next message`]
      : [`${count} · the model reads ${previews.length === 1 ? "it" : "them"} at its next step · ctrl+k drops`, `${count} · read at the next step · ctrl+k drops`, `${count} · read at the next step`]
    ).map((form) => `${HELD_INDENT}${keyText(form)}`)
    return { rows: [fit([{ text: forms.find((form) => lineWidth([{ text: form }]) <= width) ?? forms.at(-1)!, fg: "muted" }], width)] }
  }
  const body: Line[] = []
  let sendChip: { row: number; from: number; to: number } | undefined
  const padded = width >= 70
  const room = Math.max(1, width - 4)
  shown.slice(0, QUEUE_SHOWN).forEach(({ preview, index: at }, index) => {
    const chips: Line = [
      ...(index === 0 ? [{ text: SEND, bold: true, ...onColor("primary") }, { text: " " }] : []),
      { text: input.handed?.has(at) ? DELIVERED : input.delivery?.[at] === "steer" ? STEER : QUEUED, bold: true, ...onColor("accent") },
    ]
    const text = truncateEnd(`${input.shell?.has(at) ? "$ " : ""}${queuedNotice(readableText(preview, { quotes: false }).replace(/\s+/g, " "))}`, Math.max(1, room - lineWidth(chips) - 4))
    const left: Line = [{ text: "… ", fg: "muted" }, { text, fg: "body" }]
    const gap = Math.max(1, room - lineWidth(left) - lineWidth(chips))
    if (index === 0) {
      const from = 2 + lineWidth(left) + gap
      sendChip = { row: 2 + (padded ? 1 : 0), from, to: from + SEND.length }
    }
    body.push([...left, { text: " ".repeat(gap) }, ...chips])
    const answer = input.replies?.get(at)
    if (answer) body.push(...wrapSpans([{ text: answer, fg: "body" }], room, [{ text: `  ${input.lead ?? "↳"} `, fg: "accent" }]).slice(0, REPLY_ROWS))
  })
  if (previews.length > QUEUE_SHOWN) body.push([{ text: `+${previews.length - QUEUE_SHOWN} more`, fg: "muted" }])
  const mode = input.mode ?? "after-response"
  // Held says why: a cancel stops the queue too, so a message of another session or a task does not restart what the user stopped;
  // a restart or an interruption holds what waited behind the turn it stopped.
  // A cancel is the user's unless another session interrupted this one (`threads`): the label names who it was.
  const cancelledBy = input.heldBySession === undefined ? undefined : readableText(input.heldBySession, { quotes: false }).replace(/\s+/g, " ").trim()
  const cancel = cancelledBy === undefined ? "Held since your cancel" : `Held since the cancel by session ${truncateEnd(cancelledBy || "untitled", HELD_AUTHOR_WIDTH)}`
  const held = input.heldBy === "restart" ? "Held since the restart" : input.heldBy === "interrupt" ? "Held since the interruption" : input.heldBy === "cancel" ? cancel : "Held"
  const label = `${input.paused ? "Paused" : input.held ? held : mode === "after-tools" ? "After tools" : mode === "immediate" ? "Sending" : "After response"}${input.away ? ` · ${HUB_AWAY_QUEUE}` : ""}`
  // Only messages the engine already holds: there is nothing left to drop or edit, so the hints say what happens instead.
  const delivered = shown.every((entry) => input.handed?.has(entry.index))
  const hints = keyText(delivered ? padded ? "delivered · the model reads it when the tool ends · ctrl+s send now" : "delivered · ctrl+s send now" : input.paused ? padded ? "/unpause to continue · ctrl+k drop last" : "/unpause · ctrl+k drop" : padded ? `ctrl+s ${input.held ? "sends them" : "send now"} · ctrl+k drop last · ${preferChord() ? "ctrl+x ^" : "alt+↑"} edit` : "ctrl+s send · ctrl+k drop")
  const header = fit(spread([{ text: "Queue", fg: "primary" }], [{ text: hints, fg: "muted" }], width), width)
  const rows = [header, ...panelGrid({ rows: [[{ title: `${previews.length} queued · ${label}`, body }]], width, compact: false, maxColumns: 1, padding: padded })]
  return { rows, ...(sendChip ? { sendChip } : {}) }
}
