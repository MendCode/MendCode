import type { Settings } from "@mendcode/protocol"
import type { Line } from "../ui/theme"
import { keyText, preferChord } from "../ui/key-labels"
import { fit, lineWidth } from "./deck"
import { readableText } from "./reply-comments"
import { truncateEnd } from "./session-list"
import { queuedNotice } from "./pr-notice"
import { HUB_AWAY_QUEUE } from "./hub-away"
import { wrap } from "./wrap"

export const QUEUE_SHOWN = 3
const ANSWER_ROWS = 4
const ANSWER_WIDTH = 96
const SEND = " ↗ Send now  ctrl+s "
const HELD_INDENT = "  "
/** Cells of another session's title in the held label, so the panel's title still fits a narrow terminal. */
const HELD_AUTHOR_WIDTH = 32

/** The top rule carries the delivery state and action, the bottom rule the shortcuts. */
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
  const delivered = shown.every((entry) => input.handed?.has(entry.index))
  const pad = width >= 64 ? "  " : " "
  const inner = Math.max(1, width - 2 - 2 * pad.length)
  const framed = (line: Line): Line => fit([{ text: `│${pad}`, fg: "border" }, ...fit(line, inner), { text: `${pad}│`, fg: "border" }], width)
  let sendChip: { row: number; from: number; to: number } | undefined
  shown.slice(0, QUEUE_SHOWN).forEach(({ preview, index: at }, index) => {
    const status = delivered ? undefined : input.handed?.has(at) ? "Delivered" : input.delivery?.[at] === "steer" ? "Steering" : undefined
    const chips: Line = status ? [{ text: ` · ${status}`, fg: "muted" }] : []
    const prefix = shown.length === 1 ? "› " : `${index + 1}. `
    const room = Math.max(1, inner - prefix.length - lineWidth(chips))
    const answer = input.replies?.get(at)?.replace(/\s+/g, " ").trim()
    const text = truncateEnd(`${input.shell?.has(at) ? "$ " : ""}${queuedNotice(readableText(preview, { quotes: false }).replace(/\s+/g, " "))}`, Math.min(86, room))
    body.push(framed([{ text: prefix, fg: "primary" }, { text, fg: "body" }, ...chips]))
    if (answer) {
      const lead = `  ${input.lead ?? "↳"} `
      const leadWidth = lineWidth([{ text: lead }])
      const textWidth = Math.max(1, Math.min(ANSWER_WIDTH, inner - leadWidth))
      const lines = wrap(answer, textWidth)
      // The whole answer stands under the message once the agent reads it; here a long one shows its start.
      lines.slice(0, ANSWER_ROWS).forEach((line, row) => body.push(framed([
        { text: row === 0 ? lead : " ".repeat(leadWidth), fg: "accent" },
        { text: row === ANSWER_ROWS - 1 && lines.length > ANSWER_ROWS ? `${truncateEnd(line, textWidth - 1)}…` : line, fg: "muted" },
      ])))
    }
  })
  if (previews.length > QUEUE_SHOWN) body.push(framed([{ text: `+${previews.length - QUEUE_SHOWN} more`, fg: "muted" }]))
  const mode = input.mode ?? "after-response"
  // Held says why: a cancel stops the queue too, so a message of another session or a task does not restart what the user stopped;
  // a restart or an interruption holds what waited behind the turn it stopped.
  // A cancel is the user's unless another session interrupted this one (`threads`): the label names who it was.
  const cancelledBy = input.heldBySession === undefined ? undefined : readableText(input.heldBySession, { quotes: false }).replace(/\s+/g, " ").trim()
  const cancel = cancelledBy === undefined ? "Held since your cancel" : `Held since the cancel by session ${truncateEnd(cancelledBy || "untitled", HELD_AUTHOR_WIDTH)}`
  const held = input.heldBy === "restart" ? "Held since the restart" : input.heldBy === "interrupt" ? "Held since the interruption" : input.heldBy === "cancel" ? cancel : "Held"
  const label = `${input.paused ? "Paused" : input.held ? held : mode === "after-tools" ? "After tools" : mode === "immediate" ? "Sending" : "After response"}${input.away ? ` · ${HUB_AWAY_QUEUE}` : ""}`
  // Only messages the engine already holds: there is nothing left to drop or edit, so the hints say what happens instead.
  const hints = keyText(input.paused ? "/unpause" : delivered ? "the model reads it when the tool ends" : `ctrl+k drop last · ${preferChord() ? "ctrl+x ^" : "alt+↑"} edit`)
  const header: Line = [{ text: "╭─ ", fg: "border" }, delivered ? { text: "Delivered", fg: "muted" } : { text: `${previews.length} queued`, fg: "accent", bold: true }, { text: delivered && !input.paused && !input.held && !input.away ? " " : ` · ${label} `, fg: "body" }]
  const space = width - lineWidth(header) - 3
  const send = space >= SEND.length + 3 ? SEND : " ↗ Send "
  const to = width - 3
  const from = to - lineWidth([{ text: send }])
  if (!delivered && !input.paused && from >= lineWidth(header) + 2) {
    header.push({ text: "─".repeat(from - lineWidth(header) - 1) + " ", fg: "border" }, { text: send, fg: "accent", bold: true, bg: "element" }, { text: " ─╮", fg: "border" })
    sendChip = { row: 0, from, to }
  } else {
    header.push({ text: "─".repeat(Math.max(0, width - lineWidth(header) - 1)) + "╮", fg: "border" })
  }
  const footer: Line = [{ text: "╰─", fg: "border" }]
  if (lineWidth([{ text: hints }]) + 6 <= width) footer.push({ text: ` ${hints} `, fg: "muted" })
  footer.push({ text: "─".repeat(Math.max(0, width - lineWidth(footer) - 1)) + "╯", fg: "border" })
  const rows = [fit(header, width), ...body, fit(footer, width)]
  return { rows, ...(sendChip ? { sendChip } : {}) }
}
