import type { BlobRef } from "@mendcode/protocol"

/**
 * Media waiting for submit (stored blobs), or a small text file or folder inlined at submit time. `label` is the token that stands for
 * it in the prompt text (`[Image #1]`, `[PDF design.pdf]`, `[notes.txt]`, `[codeconfig/]`); an attachment without one (the chip-row
 * setting, a draft from before tokens) is sent after the text.
 */
export type PendingAttachment =
  | { kind: "image"; ref: BlobRef; name: string; width?: number; height?: number; label?: string }
  | { kind: "document"; ref: BlobRef; name: string; label?: string }
  | { kind: "text"; name: string; content: string; directory?: boolean; label?: string }
  /** Any other file: the model is told its path and a note (name, size, type), never its bytes. `path` is where the chat can read it. */
  | { kind: "file"; name: string; path: string; size: number; type: string; label?: string }

/** Files one message carries, and the draft of one (the protocol's bound). */
export const MAX_MESSAGE_FILES = 32

/** A stretch of a text, as `slice` takes it. */
export type Span = { from: number; to: number }

/** 512 B / 1.5 KB / 240 KB / 12.4 MB — base 1024, a trailing ".0" dropped. Independent of the lazily-loaded storage page (P5): chips render on every keystroke, before /storage ever opens. */
export function formatAttachmentBytes(bytes: number): string {
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ["KB", "MB", "GB"]
  let value = bytes / 1024
  let unit = 0
  while (value >= 1023.95 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value.toFixed(1).replace(/\.0$/, "")} ${units[unit]}`
}

const IMAGE_TOKEN = /^\[Image #(\d+)\]$/

/** "[Image #2 · 1440×900 · 240 KB]" (the token's number, else the index among only the image attachments; size omitted when unknown) for an image, "name · size" for a PDF, the file name for a text attachment. */
export function attachmentLabel(pending: readonly PendingAttachment[], index: number): string {
  const item = pending[index]!
  if (item.kind === "text") return item.name
  if (item.kind === "file") return `${item.name} · ${formatAttachmentBytes(item.size)}`
  if (item.kind === "document") return `${item.name} · ${formatAttachmentBytes(item.ref.bytes)}`
  const imageIndex = Number(IMAGE_TOKEN.exec(item.label ?? "")?.[1]) || pending.slice(0, index + 1).filter((p) => p.kind === "image").length
  const size = item.width && item.height ? `${item.width}×${item.height} · ` : ""
  return `[Image #${imageIndex} · ${size}${formatAttachmentBytes(item.ref.bytes)}]`
}

/** Cells a file name may take inside a token; a longer one keeps its start and its end (the extension). */
const TOKEN_NAME_CELLS = 28

/** The name as a token shows it: control characters and brackets turned to spaces, a name past `TOKEN_NAME_CELLS` cut in the middle. */
export function tokenName(name: string): string {
  const clean = [...name.replace(/[\x00-\x1f\x7f\[\]]/g, " ").replace(/\s+/g, " ").trim()]
  const text = clean.length > TOKEN_NAME_CELLS ? `${clean.slice(0, TOKEN_NAME_CELLS - 11).join("")}…${clean.slice(-10).join("")}` : clean.join("")
  return text || "file"
}

const fileTokenBase = (name: string, size: number) => `File: ${tokenName(name)} · ${formatAttachmentBytes(size)}`

/** Whether `label` is a token `attachmentToken` gives a file of this name and size. */
export const isFileToken = (label: string, name: string, size: number): boolean => {
  const start = `[${fileTokenBase(name, size)}`
  return label.startsWith(start) && /^(?: #\d+)?\]$/.test(label.slice(start.length))
}

/**
 * The token for an attachment about to join `pending`: `[Image #N]` with N one past the highest image number any pending attachment
 * holds or the session already sent (`sent`, from `sentImageNumber`; a token that was deleted may come back with undo, so its number is
 * not reused), `[PDF name.pdf]`, `[name.txt]` or `[folder/]`. Never the label of another pending attachment: a second `[PDF a.pdf]` is
 * `[PDF a.pdf #2]`. Nor one already in `written`, the words and quotes that go in the same message.
 */
export function attachmentToken(pending: readonly PendingAttachment[], item: PendingAttachment, sent = 0, written = ""): string {
  if (item.kind === "image") {
    const highest = pending.reduce((max, other) => Math.max(max, Number(IMAGE_TOKEN.exec(other.label ?? "")?.[1]) || 0), sent)
    let number = highest + 1
    while (written.includes(`[Image #${number}]`)) number++
    return `[Image #${number}]`
  }
  const base = item.kind === "file" ? fileTokenBase(item.name, item.size) : item.kind === "document" ? `PDF ${tokenName(item.name)}` : `${tokenName(item.name)}${item.directory ? "/" : ""}`
  const taken = new Set(pending.flatMap((other) => (other.label ? [other.label] : [])))
  let label = `[${base}]`
  for (let n = 2; taken.has(label) || written.includes(label); n++) label = `[${base} #${n}]`
  return label
}

/**
 * The highest image number the session's sent messages used: their `[Image #N]` labels, or their count of images when a message carried
 * images without labels. The next pasted image goes on from it instead of starting at #1 again.
 */
export function sentImageNumber(messages: Iterable<{ attachments?: ReadonlyArray<{ mime: string; label?: string | undefined }> | undefined }>): number {
  let highest = 0
  let count = 0
  for (const message of messages) for (const attachment of message.attachments ?? []) {
    if (!attachment.mime.startsWith("image/")) continue
    count++
    highest = Math.max(highest, Number(IMAGE_TOKEN.exec(attachment.label ?? "")?.[1]) || 0)
  }
  return Math.max(highest, count)
}

/** Every token label the pending attachments carry: what the prompt editor treats as one character. */
export const attachmentLabels = (pending: readonly PendingAttachment[]): string[] => pending.flatMap((item) => (item.label ? [item.label] : []))

/** How a token is drawn in the prompt and the transcript: the chip badge colors the transcript already gives an image, a PDF and a text file. */
export type TokenLook = { label: string; role: "accent" | "primary" | "secondary" }

export const tokenLooks = (pending: readonly PendingAttachment[]): TokenLook[] => pending.flatMap((item) => (item.label ? [{ label: item.label, role: item.kind === "image" ? "accent" as const : item.kind === "document" ? "primary" as const : "secondary" as const }] : []))

/**
 * The attachments that still belong to the prompt: one that has no token (the chip row, an older draft), and one whose token is
 * still in the text. A deleted token takes its attachment with it; undo brings both back, so the entry itself is kept until the
 * prompt is sent or cleared. Two entries with one label (queued prompts merged into one) need that many copies of it.
 */
export function liveAttachments<A extends { label?: string }>(pending: readonly A[], text: string): A[] {
  if (!pending.some((item) => item.label)) return pending as A[]
  const seen = new Map<string, number>()
  return pending.filter((item) => {
    if (!item.label) return true
    const used = (seen.get(item.label) ?? 0) + 1
    seen.set(item.label, used)
    return occurrences(text, item.label) >= used
  })
}

/**
 * Hands each attachment to the text that holds its token (a comment brought back from a draft or the queue); the ones no text holds are
 * `rest`, the prompt's own. `places` says which text each one goes with (`commentPlaces`); one that has no place goes to the first text
 * that has its token.
 */
export function claimAttachments<T extends { text: string }, A extends { label?: string } = PendingAttachment>(texts: readonly T[], pending: readonly A[], places: ReadonlyArray<number | undefined> = []): { texts: Array<T & { attachments?: A[] }>; rest: A[] } {
  let rest = [...pending]
  const placed = new Map(pending.map((attachment, index) => [attachment, places[index]]))
  const claimed = texts.map((item, index) => {
    const here = rest.filter((attachment) => attachment.label && (placed.get(attachment) ?? index) === index)
    // One that says it stands here has its token before one that only looks for it.
    const live = liveAttachments([...here].sort((a, b) => Number(placed.get(a) === undefined) - Number(placed.get(b) === undefined)), item.text)
    const own = here.filter((attachment) => live.includes(attachment))
    rest = rest.filter((attachment) => !own.includes(attachment))
    // A saved draft's comment may hold files of its own already (those that go by their path).
    return own.length ? { ...item, attachments: [...((item as { attachments?: A[] }).attachments ?? []), ...own] } : item
  })
  return { texts: claimed, rest }
}

/** The files of a comment being edited: its own, and for a token of it that came back with none, that file of the comment as it was (`before`). */
export function editedAttachments(text: string, own: readonly PendingAttachment[], before: readonly PendingAttachment[]): PendingAttachment[] {
  const have = new Set(attachmentLabels(own))
  return [...own, ...liveAttachments(before.filter((item) => item.label && !have.has(item.label)), text).map((item) => ({ ...item }))]
}

function occurrences(text: string, label: string): number {
  let count = 0
  for (let at = text.indexOf(label); at >= 0; at = text.indexOf(label, at + label.length)) count++
  return count
}

/** What the row over the prompt draws, by the `attachmentChips` setting: `inline` only the attachments that have no token in the text, `above` and `both` every one. */
export const chipRowAttachments = (live: readonly PendingAttachment[], mode: "inline" | "above" | "both"): PendingAttachment[] =>
  mode === "inline" ? live.filter((item) => !item.label) : [...live]

/** The refs of attachments as drafts, the queue and the wire keep them: with the name and the token they stand for. */
export const refOf = (item: PendingAttachment & { kind: "image" | "document" }): BlobRef => ({ ...item.ref, ...(item.name ? { name: item.name.slice(0, 255) } : {}), ...(item.label ? { label: item.label } : {}) })

/** The media refs a saved draft keeps for the prompt as it is now (a text file or folder is not part of a draft). */
export const draftRefs = (pending: readonly PendingAttachment[], text: string): BlobRef[] => liveAttachments(pending, text).flatMap((item) => (item.kind === "image" || item.kind === "document" ? [refOf(item)] : []))

/** The files a restored text names that did not come back with it (`held`: the tokens of those that did), as a notice; undefined when there are none. */
export function notRestored(text: string, held: readonly string[] = []): string | undefined {
  const [first, ...others] = new Set(text.match(/\[File: [^\[\]\n]+ · [\d.]+ (?:B|KB|MB|GB)(?: #\d+)?\]/g)?.filter((token) => !held.includes(token)))
  return first && `${first}${others.length ? ` and ${others.length} more` : ""} did not come back with the draft · attach it again`
}

/**
 * Refs from a draft, the queue or an earlier message as pending attachments. A ref that carries its token keeps it (the restored
 * text holds the token too); one that does not, from before tokens, is sent after the text like any chip.
 */
export function pendingFromRefs(refs: readonly BlobRef[]): PendingAttachment[] {
  return refs.map((full): PendingAttachment => {
    const { label, at: _at, ...ref } = full
    const pdf = ref.mime === "application/pdf"
    // A long text or a text file that went as an attachment is no picture: only an image is drawn and numbered as one.
    return { kind: pdf || ref.mime === "text/plain" ? "document" : "image", ref, name: ref.name ?? (pdf ? "document.pdf" : ref.mime === "text/plain" ? "text.txt" : "image"), ...(label ? { label } : {}) }
  })
}

/** Where `composeSubmission` looks for tokens: `text` stands character for character over the message, and `span` is the part of it for the attachment at `index` (undefined: none, it goes after the text). */
export type TokenSearch = { text: string; span(index: number): Span | undefined }

/** `refs` with the place of each one's token among the words in `span`, so the text can be taken apart again later (`commentPlaces`). */
export function placeRefs(refs: readonly BlobRef[], text: string, span: Span | undefined): BlobRef[] {
  const next = new Map<string, number>()
  return refs.map((ref) => {
    if (!ref.label || !span) return ref
    const at = text.indexOf(ref.label, next.get(ref.label) ?? span.from)
    if (at < 0 || at + ref.label.length > span.to) return ref
    next.set(ref.label, at + ref.label.length)
    return { ...ref, at: at + ref.label.length }
  })
}

/**
 * Splits user.submit: image/PDF refs go to attachments; text files are fenced and put in the text. An attachment whose token is in
 * `text` is placed there: its ref carries the token and the offset right after it (`prefix` is what the caller puts before the text
 * afterwards), and a text file's block follows the line its token is on, so the model reads that sentence whole and the file right
 * after it. An attachment
 * without a token, or whose token the text no longer holds, goes after the text as it always has. `text` is the final text before
 * `prefix`; the offsets are computed on what is returned. `within` says where the token of each one is looked for when that is
 * not all of `text`: a token counts only among the words the attachment goes with, wherever else it is named.
 */
export function composeSubmission(text: string, pending: readonly PendingAttachment[], prefix = "", within?: TokenSearch): { text: string; attachments: BlobRef[] } {
  const claimed = new Set<number>()
  const placed: Array<{ item: PendingAttachment; start: number; end: number }> = []
  const loose: PendingAttachment[] = []
  const search = within?.text ?? text
  for (const [index, item] of pending.entries()) {
    let start = -1
    const span = within ? within.span(index) : { from: 0, to: text.length }
    if (item.label && span) {
      for (let at = search.indexOf(item.label, span.from); at >= 0 && at + item.label.length <= span.to; at = search.indexOf(item.label, at + item.label.length)) {
        if (!claimed.has(at)) {
          start = at
          break
        }
      }
    }
    if (start < 0) loose.push(item)
    else (claimed.add(start), placed.push({ item, start, end: start + item.label!.length }))
  }
  placed.sort((a, b) => a.start - b.start)

  const block = (item: PendingAttachment & { kind: "text" | "file" }) => {
    if (item.kind === "file") return `[attached file: ${item.name} · ${formatAttachmentBytes(item.size)} · ${item.type}]\npath: ${item.path}`
    const fence = fileFence(item.content)
    return `[attached file: ${item.name}]\n${fence}\n${item.content}\n${fence}`
  }
  const refs = new Map<PendingAttachment, BlobRef>()
  let body = ""
  let cursor = 0
  let afterBlock = false
  // A text file's block waits for the end of its token's line: a sentence around a pasted file reaches the model whole.
  const waiting: string[] = []
  let waitingEnd = 0
  const take = (to: number) => {
    const chunk = text.slice(cursor, to)
    body += afterBlock ? chunk.replace(/^\n/, "") : chunk
    afterBlock = false
    cursor = to
  }
  const flush = () => {
    if (!waiting.length) return
    take(waitingEnd)
    body += `\n\n${waiting.join("\n\n")}\n\n`
    waiting.length = 0
    afterBlock = true
  }
  for (const { item, start, end } of placed) {
    if (waiting.length && start >= waitingEnd) flush()
    take(end)
    if (item.kind === "text" || item.kind === "file") {
      waiting.push(block(item))
      const newline = text.indexOf("\n", end)
      waitingEnd = newline < 0 ? text.length : newline
    } else refs.set(item, { ...refOf(item), at: prefix.length + body.length })
  }
  flush()
  const tail = text.slice(cursor)
  body += afterBlock ? tail.replace(/^\n/, "") : tail
  if (afterBlock && !tail.trim()) body = body.replace(/\n+$/, "")

  const blocks: string[] = []
  for (const item of loose) {
    // The name rides along for display in the transcript; the hash stays the identity.
    if (item.kind !== "text" && item.kind !== "file") refs.set(item, item.name ? { ...item.ref, name: item.name.slice(0, 255) } : item.ref)
    else blocks.push(block(item))
  }
  return { text: [body, ...blocks].filter(Boolean).join("\n\n"), attachments: pending.flatMap((item) => (refs.has(item) ? [refs.get(item)!] : [])) }
}

/** A file block's fence: three backticks, or one more than the longest backtick run in the file, so no fence inside it closes the block (CommonMark). */
function fileFence(content: string): string {
  let longest = 0
  for (const run of content.matchAll(/`+/g)) longest = Math.max(longest, run[0].length)
  return "`".repeat(Math.max(3, longest + 1))
}

/** What a path starts with: an optional quote, then `file://`, `~/` or `/`. */
const PATH_START = /^["']?(?:file:\/\/|~\/|\/)/
/** A name that ends in a file extension: the mark of one path whose spaces were not escaped. */
const PATH_EXTENSION = /\.[A-Za-z0-9]{1,8}["']?$/

/**
 * One line cut into the words a shell sees: a space or tab ends a word unless a backslash escapes it or it is inside quotes. Each word
 * keeps its quotes and escapes (the daemon undoes them). A no-break or narrow no-break space, as in a macOS screenshot's name, belongs to its word.
 */
function shellWords(line: string): string[] {
  const words: string[] = []
  let word = ""
  let quote = ""
  for (let at = 0; at < line.length; at++) {
    const char = line[at]!
    if (char === "\\" && quote !== "'" && at + 1 < line.length) { word += char + line[++at]; continue }
    if (quote) { if (char === quote) quote = ""; word += char; continue }
    if (char === "'" || char === '"') { quote = char; word += char; continue }
    if (char === " " || char === "\t") { if (word) words.push(word); word = ""; continue }
    word += char
  }
  if (word) words.push(word)
  return words
}

/**
 * When every non-empty line of a bracketed paste is made of local paths, returns them in order so the caller can resolve and attach
 * each one instead of inserting the paste as text. A line holds one path or several (a terminal puts a dropped selection on one line,
 * separated by spaces), quoted or with escaped spaces; a line that is one path ending in a file extension may also keep plain spaces.
 * `undefined` for any other paste (plain text, a mix of prose and paths, or an empty paste).
 */
export function pastedPaths(text: string): string[] | undefined {
  const paths: string[] = []
  for (const raw of text.split("\n")) {
    const line = raw.replace(/^[ \t\r]+|[ \t\r]+$/g, "")
    if (!line) continue
    const words = shellWords(line)
    if (words.length > 0 && words.every((word) => PATH_START.test(word))) paths.push(...words)
    else if (PATH_START.test(line) && PATH_EXTENSION.test(line) && !/["']/.test(line.slice(1, -1))) paths.push(line)
    else return undefined
  }
  return paths.length ? paths : undefined
}
