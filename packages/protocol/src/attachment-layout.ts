/**
 * Where in the text of a user message each attachment belongs (docs/attachments.md, "Inline tokens"). Zod-free, so the terminal's
 * startup graph and every engine can use it.
 *
 * The prompt shows an attachment as a token in the text (`[Image #1]`). On the wire the token stays in the text and the attachment's
 * `BlobRef` carries two additive fields: `label`, the token's text, and `at`, the offset right after it in the text as the client
 * sent it. The label is the anchor: the daemon prepends or appends text and masks secrets after the client composed the message, so
 * an offset alone would drift; `at` is only trusted when the label still stands there.
 */

/** The fields of a `BlobRef` that place it. */
export type PlacedRef = { at?: number | undefined; label?: string | undefined }

/** Offsets are UTF-16 units, like `String.prototype.slice`. */
export type LayoutPart = { text: string } | { ref: number }

/** The longest label a ref may carry. */
export const MAX_ATTACHMENT_LABEL = 80

type Located = { ref: number; start: number; end: number }

/** Every place `label` stands in `text`, also where two of them overlap. */
function occurrences(text: string, label: string): number[] {
  const starts: number[] = []
  for (let at = text.indexOf(label); at >= 0; at = text.indexOf(label, at + 1)) starts.push(at)
  return starts
}

/** The refs of a text that `by` characters were put in front of (negative: taken off): each place moves with its token. One that no longer fits is left to its label. */
export function shiftPlaced<T extends PlacedRef>(refs: readonly T[], by: number): T[] {
  return refs.map((ref) => {
    if (ref.at === undefined || by === 0) return ref
    const { at, ...rest } = ref
    return at + by >= (ref.label?.length ?? 0) ? { ...ref, at: at + by } : rest as T
  })
}

/** The refs of `text` as they stand in what is shown of it: the message alone, without what was put in front for the model. */
export const placedInShown = <T extends PlacedRef>(refs: readonly T[], text: string, shown: string): T[] => text.endsWith(shown) ? shiftPlaced(refs, shown.length - text.length) : [...refs]

/**
 * Where each placed ref stands in `text`: its own hint when the label is still there, else the first free occurrence of the label. The
 * hints go first, whatever the order of the refs: one that only names its label never takes the place of one that says where it is.
 * Refs without a label, or whose label is gone, are not located.
 */
function locate(text: string, refs: readonly PlacedRef[]): Located[] {
  const found: Located[] = []
  const taken = (start: number, length: number) => found.find((other) => start < other.end && other.start < start + length)
  const take = (ref: number, start: number, length: number) => found.push({ ref, start, end: start + length })
  const placed = refs.map(({ at, label }, index) => at !== undefined && !!label && at >= label.length && text.startsWith(label, at - label.length) && !taken(at - label.length, label.length) && take(index, at - label.length, label.length))
  refs.forEach(({ label }, index) => {
    if (!label || placed[index]) return
    let start = text.indexOf(label)
    // Past the one in the way: every place before its end overlaps it, so a long text is read once.
    for (let other; start >= 0 && (other = taken(start, label.length));) start = text.indexOf(label, other.end)
    if (start >= 0) take(index, start, label.length)
  })
  return found.sort((a, b) => a.start - b.start)
}

/** The refs of `from` in `to`, the same text with its secrets masked: each stays at the same one of its label's places (the second stays the second). One whose place is not certain is left to its label. */
export function followPlaced<T extends PlacedRef>(refs: readonly T[], from: string, to: string): T[] {
  return refs.map((ref) => {
    if (ref.at === undefined || !ref.label || from === to) return ref
    const [before, after] = [occurrences(from, ref.label), occurrences(to, ref.label)]
    const start = before.length === after.length ? after[before.indexOf(ref.at - ref.label.length)] : undefined
    const { at: _moved, ...rest } = ref
    return start === undefined ? rest as T : { ...ref, at: start + ref.label.length }
  })
}

/**
 * The message as an ordered list: the text up to and including each token, then the attachment it names, and so on. An attachment
 * with no label, or whose label is no longer in the text, goes at the end in its original order. Undefined when no ref is placed:
 * the caller then keeps the plain layout (the text, then the attachments), which is what every message without tokens has always had.
 */
export function layoutAttachments(text: string, refs: readonly PlacedRef[]): LayoutPart[] | undefined {
  const located = locate(text, refs)
  if (located.length === 0) return undefined
  const parts: LayoutPart[] = []
  let cursor = 0
  for (const { ref, end } of located) {
    if (end > cursor) parts.push({ text: text.slice(cursor, end) })
    parts.push({ ref })
    cursor = Math.max(cursor, end)
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor) })
  const placed = new Set(located.map((entry) => entry.ref))
  refs.forEach((_, index) => {
    if (!placed.has(index)) parts.push({ ref: index })
  })
  return parts
}

/** The refs in the order their tokens stand in the text, then the rest: for an engine that cannot interleave. Same order as the refs when none is placed. */
export function attachmentOrder(text: string, refs: readonly PlacedRef[]): number[] {
  const parts = layoutAttachments(text, refs)
  return parts ? parts.flatMap((part) => ("ref" in part ? [part.ref] : [])) : refs.map((_, index) => index)
}

/**
 * What is wrong with the positions a client sent, or undefined. Each ref that has a position must say which token it is, the token
 * must fit in the text before that offset, and two tokens may not overlap (one token belongs to one attachment).
 */
export function attachmentPlacementProblem(text: string, refs: readonly PlacedRef[]): string | undefined {
  const spans: Array<{ start: number; end: number }> = []
  for (const ref of refs) {
    if (ref.at === undefined) continue
    if (!ref.label) return "an attachment position needs its label"
    if (ref.at > text.length) return "an attachment position is past the end of the text"
    if (ref.at < ref.label.length) return "an attachment position is before its label"
    spans.push({ start: ref.at - ref.label.length, end: ref.at })
  }
  spans.sort((a, b) => a.start - b.start)
  for (let index = 1; index < spans.length; index++) if (spans[index]!.start < spans[index - 1]!.end) return "two attachments are placed on the same token"
  return undefined
}

/** Characters of a long text that stay in the message when the rest of it goes as an attachment. */
const LONG_TEXT_HEAD = 2_000

/**
 * A text too long for one message, in two: its beginning, which stays readable in the chat, and the rest, which goes as a `text/plain`
 * attachment under `label` right after it. Cut at the end of a line, else at a space, and never inside a character. `chars`: how much
 * of the beginning stays, at most.
 */
export function splitLongText(text: string, chars = LONG_TEXT_HEAD): { head: string; label: string; rest: string } {
  const window = text.slice(0, chars)
  const line = window.lastIndexOf("\n") + 1
  const word = window.lastIndexOf(" ") + 1
  let at = line > chars / 4 ? line : word > chars / 4 ? word : window.length
  const last = text.charCodeAt(at - 1)
  if (last >= 0xd800 && last <= 0xdbff) at--
  const rest = text.slice(at)
  return { head: text.slice(0, at), label: `[Rest of the message · ${rest.length} chars]`, rest }
}

/**
 * A long paste the prompt kept as its label (`text/plain` attachment) as the model reads it: the whole text, fenced, right after
 * the label. One shape for every engine.
 */
export function pastedText(bytes: Uint8Array): string {
  return `\n<pasted>\n${new TextDecoder().decode(bytes)}\n</pasted>\n`
}

/**
 * The message with its text attachments put back in: each one's text after its label, or at the end when its label is gone, for an
 * engine that reads the message as text (Claude Code, Codex, pi, ACP agents). `texts` holds the decoded text of each text ref by index;
 * the other refs are returned in their order.
 */
export function inlineTexts<T extends PlacedRef>(text: string, refs: readonly T[], texts: ReadonlyMap<number, string>): { text: string; refs: T[] } {
  if (!texts.size) return { text, refs: [...refs] }
  const parts = layoutAttachments(text, refs)
  if (!parts) return { text: text + [...texts.values()].join(""), refs: refs.filter((_, index) => !texts.has(index)) }
  let body = ""
  const moved = [...refs]
  for (const part of parts) {
    if ("text" in part) { body += part.text; continue }
    const ref = refs[part.ref]!
    // Its token stands where it did in the text: only the texts put back before it move it.
    if (ref.at !== undefined && ref.label && body.endsWith(ref.label)) moved[part.ref] = { ...ref, at: body.length }
    body += texts.get(part.ref) ?? ""
  }
  return { text: body, refs: moved.filter((_, index) => !texts.has(index)) }
}

/** What the user wrote when `text` (their message as sent) says nothing outside its attachments' labels: the pasted texts. Undefined when they typed words of their own. */
export function onlyPasted(text: string, refs: readonly PlacedRef[], texts: ReadonlyMap<number, string>): string | undefined {
  if (!texts.size) return undefined
  const typed = refs.reduce((rest, ref) => (ref.label ? rest.replace(ref.label, " ") : rest), text)
  return /\p{L}/u.test(typed) ? undefined : attachmentOrder(text, refs).map((index) => texts.get(index) ?? "").join("")
}
