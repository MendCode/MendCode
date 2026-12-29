import { MAX_DRAFT_CHARS, splitLongText, TEXT_PUT_MAX_BYTES } from "@mendcode/protocol/wire"
import { putTextAttachment } from "../../long-text"
import type { BlobRef } from "@mendcode/protocol"
import type { PendingAttachment } from "../../view/attachments"
import { expandPastes, livePastes, type PendingPaste } from "../../view/paste-placeholders"
import type { AppContext } from "./context"

type Send = AppContext["input"]["send"]

/** Room left under the message limit for what the daemon adds (comments, IDE context, a PR reference). */
const HEADROOM = 2_048
/** Characters escaping may add to a full message before the daemon cannot store it: a stored row holds 80 KiB of JSON. */
const ESCAPE_ROOM = 12_288
/** How much of a message `text` takes: its length, or more when it is full of quotes and line breaks (code, JSON), which are stored escaped. */
const storedLength = (text: string) => Math.max(text.length, JSON.stringify(text).length - ESCAPE_ROOM)

/** Stores one long text for a message, in pieces when one frame cannot carry it. `what` names it when it cannot go; `head` is its beginning when that stays in the message, and counts too. */
async function store({ send, name, text, what, head = "" }: { send: Send; name: string; text: string; what: string; head?: string }): Promise<{ ref: BlobRef } | { error: string }> {
  const bytes = new TextEncoder().encode(text)
  const size = bytes.length + new TextEncoder().encode(head).length
  if (size > TEXT_PUT_MAX_BYTES) return { error: `${what} is ${(size / 1_048_576).toFixed(1)} MB, over the ${TEXT_PUT_MAX_BYTES / 1_048_576} MB limit · save it to a file and mention it with @` }
  const stored = await putTextAttachment({ name, bytes, send: async (put) => { const reply = await send(put); return reply.ok ? { ok: true, attachment: (reply.result as { attachment?: BlobRef } | undefined)?.attachment } : { ok: false, message: reply.error.message.replace(/^\[[A-Z]+\]: /, "") } } })
  return stored.ok ? { ref: stored.ref } : { error: `${what} could not be sent: ${stored.message}` }
}

/** A paste stored as the text attachment that stands under its label. */
export async function pasteAttachment({ send, paste }: { send: Send; paste: PendingPaste }): Promise<(PendingAttachment & { kind: "document" }) | { error: string }> {
  const stored = await store({ send, name: "paste.txt", text: paste.text, what: "the long paste" })
  return "error" in stored ? stored : { kind: "document", ref: stored.ref, name: "paste.txt", label: paste.label }
}

/** A text file or folder stored as an attachment, so it is kept with a draft and never takes room from the words around it. */
export async function fileAttachment({ send, file }: { send: Send; file: PendingAttachment & { kind: "text" } }): Promise<(PendingAttachment & { kind: "document" }) | { error: string }> {
  const name = file.name.endsWith(".txt") ? file.name : `${file.name.slice(0, 250)}.txt`
  const stored = await store({ send, name, text: file.content, what: file.name })
  return "error" in stored ? stored : { kind: "document", ref: stored.ref, name }
}

/** The longest stretch of `text` that holds none of `labels`, so cutting it never separates a label from its attachment. */
function longestStretch(text: string, labels: readonly string[]): { start: number; end: number } {
  const marks = labels.flatMap((label) => { const at = text.indexOf(label); return at < 0 ? [] : [{ start: at, end: at + label.length }] }).sort((a, b) => a.start - b.start)
  let best = { start: 0, end: 0 }
  let from = 0
  for (const mark of [...marks, { start: text.length, end: text.length }]) {
    if (mark.start - from > best.end - best.start) best = { start: from, end: mark.start }
    from = Math.max(from, mark.end)
  }
  return best
}

/**
 * A prompt longer than a message may be: the largest pastes go to the daemon as text attachments until the rest fits, then
 * the end of the longest typed stretch. Each leaves its label in the prompt, where the model reads the text, and
 * becomes an attachment of the message; the other pastes still expand into the text. Undefined when nothing had to move, else the
 * prompt, the attachments to send and the pastes still to expand, or why it could not. `labels` are those of the prompt's attachments.
 * Without `typed` (a shell line, an answer, an edited note) only the text is read, so nothing moves: a label would stand there for good.
 */
export async function moveLongText(input: { send: Send; text: string; pastes: readonly PendingPaste[]; typed: boolean; labels: readonly string[] }): Promise<{ text: string; attachments: PendingAttachment[]; pastes: PendingPaste[] } | { error: string } | undefined> {
  let { text } = input
  let pastes = livePastes(input.pastes, text)
  if (!input.typed) {
    const { length } = expandPastes(text, pastes).trim()
    return length > MAX_DRAFT_CHARS ? { error: `the text is ${Math.ceil(length / 1024)} KB; here it can be at most 64 KB · trim it, or save it to a file and mention it with @` } : undefined
  }
  const length = () => storedLength(expandPastes(text, pastes).trim())
  if (length() <= MAX_DRAFT_CHARS) return undefined
  const attachments: PendingAttachment[] = []
  for (const paste of [...pastes].sort((a, b) => b.text.length - a.text.length)) {
    if (length() <= MAX_DRAFT_CHARS - HEADROOM || paste.text.length <= paste.label.length) break
    const name = `paste-${attachments.length + 1}.txt`
    const stored = await store({ send: input.send, name, text: paste.text, what: "the long paste" })
    if ("error" in stored) return stored
    attachments.push({ kind: "document", ref: stored.ref, name, label: paste.label })
    pastes = pastes.filter((each) => each !== paste)
  }
  while (length() > MAX_DRAFT_CHARS - HEADROOM) {
    const labels = [...input.labels, ...pastes.map((paste) => paste.label), ...attachments.flatMap((item) => item.label ?? [])]
    const { start, end } = longestStretch(text, labels)
    const { head, label: plain, rest } = splitLongText(text.slice(start, end))
    if (rest.length <= plain.length) break
    // Two stretches of one length would share a label, and each label stands for one attachment.
    let label = plain
    for (let copy = 2; labels.includes(label); copy++) label = `${plain.slice(0, -1)} · ${copy}]`
    const name = `message-${attachments.length + 1}.txt`
    const stored = await store({ send: input.send, name, text: rest, head, what: "the message" })
    if ("error" in stored) return stored
    attachments.push({ kind: "document", ref: stored.ref, name, label })
    text = text.slice(0, start) + head + label + text.slice(end)
  }
  if (length() > MAX_DRAFT_CHARS) return { error: `the typed text alone is ${Math.ceil(length() / 1024)} KB; here it can be at most 64 KB · trim it, or save it to a file and mention it with @` }
  return { text, attachments, pastes }
}

/**
 * The attachments of a message of `length` characters whose text files would make it too long: the largest files go as text
 * attachments, each under its own label, until the rest fits. An attached file never takes room from what the person typed.
 */
export async function moveTextFiles(input: { send: Send; length: number; attachments: readonly PendingAttachment[] }): Promise<{ attachments: PendingAttachment[] } | { error: string }> {
  const attachments = [...input.attachments]
  const length = () => attachments.reduce((total, item) => total + (item.kind === "text" ? item.content.length + item.name.length + 64 : 0), input.length)
  const files = input.attachments.filter((item) => item.kind === "text").sort((a, b) => b.content.length - a.content.length)
  for (const file of files) {
    if (length() <= MAX_DRAFT_CHARS - HEADROOM) break
    const name = file.name.endsWith(".txt") ? file.name : `${file.name.slice(0, 250)}.txt`
    const stored = await store({ send: input.send, name, text: file.content, what: file.name })
    if ("error" in stored) return stored
    attachments[attachments.indexOf(file)] = { kind: "document", ref: stored.ref, name, ...(file.label ? { label: file.label } : {}) }
  }
  return { attachments }
}
