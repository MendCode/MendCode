import { MAX_ATTACHMENT_LABEL, MAX_INLINE_TEXT, splitLongText, type BlobRef } from "@mendcode/protocol"
import { MAX_EVENT_BYTES } from "@mendcode/store"

/** Room left under the message limit for what the daemon adds (session context, a PR reference). */
const HEADROOM = 2_048
/** Attachments one message carries. */
export const MAX_ATTACHMENTS = 32
/** Room one attachment takes in the stored message: its hash, type, name and label. */
const REF_CHARS = 300
/** Characters a moved text leaves in the message: its beginning, or a few words when many texts share the room. */
const HEADS = [2_000, 200]

/** One piece of an HTTP prompt, in order: who reads it, and the name of the file it came from. */
export type PromptPiece = { text: string; file?: string; model: boolean; shown: boolean }

/** A prompt over a limit its schema cannot see; the message goes to the client as it is. */
export class PromptTooLong extends RangeError {}

const fileLabel = (name: string) => {
  const label = `[file ${name.replace(/[\x00-\x1f\x7f[\]]/g, " ")}]`
  return label.length <= MAX_ATTACHMENT_LABEL ? label : `${label.slice(0, MAX_ATTACHMENT_LABEL - 2)}…]`
}

/**
 * The pieces as one message: what the model reads (`text`) and what the chat shows (`display`). What fits stays in the message.
 * Otherwise files alone are stored when that is enough, else the largest files, then the largest texts, as `text/plain` attachments
 * until the rest fits; each leaves its label (a text also its beginning) and the model reads it whole where the label stands. So no
 * text limit counts an attached file.
 * One so short that its attachment takes more room than it leaves goes last.
 * Text only the chat shows is never moved, since the model would read its attachment: it fits whole or the prompt is refused before
 * anything is stored. `slots`: the attachments the message has left. `places`: where each piece starts in `text` and how much of it stayed there.
 */
export async function fitPrompt(pieces: readonly PromptPiece[], put: (name: string, bytes: Uint8Array) => Promise<BlobRef>, slots = MAX_ATTACHMENTS): Promise<{ text: string; display: string; attachments: BlobRef[]; places: Map<PromptPiece, { start: number; kept: number }> }> {
  const moved = new Map<PromptPiece, { inText: string; label: string; rest: string }>()
  const inText = (piece: PromptPiece) => moved.get(piece)?.inText ?? (piece.file === undefined ? piece.text : `File ${piece.file}:\n${piece.text}`)
  const inChat = (piece: PromptPiece) => piece.file === undefined ? inText(piece) : fileLabel(piece.file)
  const text = () => pieces.filter((piece) => piece.model).map(inText).join("\n")
  const display = () => pieces.filter((piece) => piece.shown).map(inChat).join("\n")
  /** Whether the message can be stored: one row holds what the model reads and, when the chat shows something else, that twice (shown, and as the user's own request). */
  const fits = () => {
    const read = text(), shown = display()
    if (read.length > MAX_INLINE_TEXT - HEADROOM || shown.length > MAX_INLINE_TEXT) return false
    return JSON.stringify(read).length + (shown === read ? 0 : 2 * JSON.stringify(shown).length) + REF_CHARS * (MAX_ATTACHMENTS - slots + moved.size) <= MAX_EVENT_BYTES - 2 * HEADROOM
  }
  const copies = text() === display() ? 1 : 3
  /** Room the stored message gains when a piece moves; negative when its attachment takes more than the piece did. */
  const gain = (piece: PromptPiece, { label, rest }: { label: string; rest: string }) =>
    (JSON.stringify(rest).length - JSON.stringify(label).length) * (piece.file === undefined && piece.shown ? copies : 1) - REF_CHARS
  const bySize = pieces.filter((piece) => piece.model).sort((a, b) => Number(b.file !== undefined) - Number(a.file !== undefined) || b.text.length - a.text.length)
  // Files alone first, however small: once none is left in the text, the chat shows what the model reads and one copy is stored, not three.
  for (const piece of bySize) {
    if (piece.file === undefined || !piece.text || moved.size >= slots || fits()) break
    const label = fileLabel(piece.file)
    moved.set(piece, { inText: label, label, rest: piece.text })
  }
  for (const chars of HEADS) {
    if (fits()) break
    moved.clear()
    const cuts = bySize.map((piece) => {
      const cut = piece.file === undefined ? splitLongText(piece.text, chars) : { head: "", label: fileLabel(piece.file), rest: piece.text }
      return { piece, ...cut, gain: gain(piece, cut) }
      // One no longer than its label gains no room (an empty file could not even be stored).
    }).filter((cut) => cut.rest.length > cut.label.length)
    // Files before texts; short of room or of attachments, whatever gains most. What gains nothing is tried last, for the text limit.
    cuts.sort((a, b) => chars === HEADS[0] ? Number(b.gain > 0) - Number(a.gain > 0) : b.gain - a.gain)
    for (const { piece, head, label, rest } of cuts) {
      if (moved.size >= slots || fits()) break
      moved.set(piece, { inText: head + label, label, rest })
    }
  }
  if (!fits()) throw new PromptTooLong(pieces.some((piece) => !piece.model)
    ? "The message is too long: ignored text cannot be shortened, so send less of it"
    : "The message is too long: it has too many parts to shorten, so send fewer or join them")
  const attachments: BlobRef[] = []
  const places = new Map<PromptPiece, { start: number; kept: number }>()
  /** Where the text of the pieces before ends. */
  let start = 0
  for (const piece of pieces) {
    if (!piece.model) continue
    const at = start + inText(piece).length
    const long = moved.get(piece)
    places.set(piece, { start, kept: inText(piece).length - (long?.label.length ?? 0) })
    start = at + 1
    if (!long) continue
    const name = piece.file === undefined ? `message-${attachments.length + 1}.txt` : piece.file.endsWith(".txt") ? piece.file : `${piece.file.slice(0, 250)}.txt`
    attachments.push({ ...await put(name, new TextEncoder().encode(long.rest)), name, label: long.label, /* Its own label, not the same words somewhere in the message. */ at })
  }
  return { text: text(), display: display(), attachments, places }
}

/** Which field of a request is too long, and its limit; undefined for any other problem. */
export function tooLong(error: unknown): string | undefined {
  if (error instanceof PromptTooLong) return error.message
  const issues = (error as { issues?: Array<{ code?: string; maximum?: unknown; path?: PropertyKey[] }> } | undefined)?.issues
  const issue = Array.isArray(issues) ? issues.find((each) => each.code === "too_big") : undefined
  return issue ? `${(issue.path ?? []).map(String).join(".") || "The request"} is too long; the limit is ${Number(issue.maximum).toLocaleString("en-US")}` : undefined
}
