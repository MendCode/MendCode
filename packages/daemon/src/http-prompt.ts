import { MAX_ATTACHMENT_LABEL, MAX_INLINE_TEXT, splitLongText, type BlobRef } from "@mendcode/protocol"

/** Room left under the message limit for what the daemon adds (session context, a PR reference). */
const HEADROOM = 2_048

/** One piece of an HTTP prompt, in order: who reads it, and the name of the file it came from. */
export type PromptPiece = { text: string; file?: string; model: boolean; shown: boolean }

const fileLabel = (name: string) => {
  const label = `[file ${name.replace(/[\x00-\x1f\x7f[\]]/g, " ")}]`
  return label.length <= MAX_ATTACHMENT_LABEL ? label : `${label.slice(0, MAX_ATTACHMENT_LABEL - 2)}…]`
}

/**
 * The pieces as one message: what the model reads (`text`) and what the chat shows (`display`). What fits stays in the message.
 * Otherwise the largest files, then the largest texts, are stored as `text/plain` attachments until the rest fits; each leaves its
 * label (a text also its beginning) and the model reads it whole where the label stands. So no text limit counts an attached file.
 */
export async function fitPrompt(pieces: readonly PromptPiece[], put: (name: string, bytes: Uint8Array) => Promise<BlobRef>): Promise<{ text: string; display: string; attachments: BlobRef[] }> {
  const moved = new Map<PromptPiece, { inText: string; label: string; rest: string }>()
  const inText = (piece: PromptPiece) => moved.get(piece)?.inText ?? (piece.file === undefined ? piece.text : `File ${piece.file}:\n${piece.text}`)
  const inChat = (piece: PromptPiece) => piece.file === undefined ? inText(piece) : fileLabel(piece.file)
  const text = () => pieces.filter((piece) => piece.model).map(inText).join("\n")
  const display = () => pieces.filter((piece) => piece.shown).map(inChat).join("\n")
  const bySize = [...pieces].sort((a, b) => Number(b.file !== undefined) - Number(a.file !== undefined) || b.text.length - a.text.length)
  for (const piece of bySize) {
    if (Math.max(text().length, display().length) <= MAX_INLINE_TEXT - HEADROOM) break
    if (piece.file !== undefined) {
      const label = fileLabel(piece.file)
      moved.set(piece, { inText: label, label, rest: piece.text })
    } else {
      const { head, label, rest } = splitLongText(piece.text)
      if (rest) moved.set(piece, { inText: head + label, label, rest })
    }
  }
  const attachments: BlobRef[] = []
  for (const piece of pieces) {
    const long = moved.get(piece)
    if (!long) continue
    const name = piece.file === undefined ? `message-${attachments.length + 1}.txt` : piece.file.endsWith(".txt") ? piece.file : `${piece.file.slice(0, 250)}.txt`
    // Text only the chat shows stays out of what the model reads: its attachment would be read.
    if (piece.model) attachments.push({ ...await put(name, new TextEncoder().encode(long.rest)), name, label: long.label })
  }
  return { text: text(), display: display(), attachments }
}

/** Which field of a request is too long, and its limit; undefined for any other problem. */
export function tooLong(error: unknown): string | undefined {
  const issues = (error as { issues?: Array<{ code?: string; maximum?: unknown; path?: PropertyKey[] }> } | undefined)?.issues
  const issue = Array.isArray(issues) ? issues.find((each) => each.code === "too_big") : undefined
  return issue ? `${(issue.path ?? []).map(String).join(".") || "The request"} is too long; the limit is ${Number(issue.maximum).toLocaleString("en-US")}` : undefined
}
