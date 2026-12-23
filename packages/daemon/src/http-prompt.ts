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
 * Otherwise the largest files, then the largest texts, are stored as `text/plain` attachments until the rest fits; each leaves its
 * label (a text also its beginning) and the model reads it whole where the label stands. So no text limit counts an attached file.
 * Text only the chat shows is never moved, since the model would read its attachment: it fits whole or the prompt is refused before
 * anything is stored. `slots`: the attachments the message has left.
 */
export async function fitPrompt(pieces: readonly PromptPiece[], put: (name: string, bytes: Uint8Array) => Promise<BlobRef>, slots = MAX_ATTACHMENTS): Promise<{ text: string; display: string; attachments: BlobRef[] }> {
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
  const bySize = pieces.filter((piece) => piece.model).sort((a, b) => Number(b.file !== undefined) - Number(a.file !== undefined) || b.text.length - a.text.length)
  for (const chars of HEADS) {
    if (fits()) break
    moved.clear()
    // Short of room, what the chat shows goes first: it is stored more than once.
    for (const piece of chars === HEADS[0] ? bySize : [...bySize].sort((a, b) => Number(b.shown) - Number(a.shown))) {
      if (moved.size >= slots || fits()) break
      const { head, label, rest } = piece.file === undefined ? splitLongText(piece.text, chars) : { head: "", label: fileLabel(piece.file), rest: piece.text }
      // One no longer than its label gains no room (an empty file could not even be stored).
      if (rest.length > label.length) moved.set(piece, { inText: head + label, label, rest })
    }
  }
  if (!fits()) throw new PromptTooLong("The message is too long: ignored text cannot be shortened, so send less of it")
  const attachments: BlobRef[] = []
  for (const piece of pieces) {
    const long = moved.get(piece)
    if (!long) continue
    const name = piece.file === undefined ? `message-${attachments.length + 1}.txt` : piece.file.endsWith(".txt") ? piece.file : `${piece.file.slice(0, 250)}.txt`
    attachments.push({ ...await put(name, new TextEncoder().encode(long.rest)), name, label: long.label })
  }
  return { text: text(), display: display(), attachments }
}

/** Which field of a request is too long, and its limit; undefined for any other problem. */
export function tooLong(error: unknown): string | undefined {
  if (error instanceof PromptTooLong) return error.message
  const issues = (error as { issues?: Array<{ code?: string; maximum?: unknown; path?: PropertyKey[] }> } | undefined)?.issues
  const issue = Array.isArray(issues) ? issues.find((each) => each.code === "too_big") : undefined
  return issue ? `${(issue.path ?? []).map(String).join(".") || "The request"} is too long; the limit is ${Number(issue.maximum).toLocaleString("en-US")}` : undefined
}
