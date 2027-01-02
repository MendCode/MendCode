import type { BlobRef } from "@mendcode/protocol"
import { redactSecrets } from "@mendcode/protocol/wire"
import { isFileToken, liveAttachments, type PendingAttachment, type Span } from "./attachments"

/**
 * Comments on passages of the assistant's answer: the pure model behind the chips. A comment is a quoted passage plus the user's
 * words; several of them travel in ONE user message that stays one input in the TUI. This file owns the wire format the model
 * receives (`buildCommentMessage`, and `parseCommentMessage` for the transcript to fold it again), the form comments take inside the
 * saved draft (`buildCommentDraft`, `parseCommentDraft`: the same envelope with a few more attributes, so no protocol field is
 * needed and an older daemon or client stores and restores it as text), the walk over an answer's units for the keyboard-only reply
 * mode (`replyUnits`) and how a quote is found again in drawn rows (`locateQuote`), which keeps the gutter marks honest after a
 * resize and drops them after a compaction.
 */

/** Most comments held at once: the gutter mark and the chip number are one digit. The `commentMax` setting may only lower it. */
export const MAX_COMMENTS = 9
/** One quote is cut here (the wire says by how much); a longer passage is a selection that was not meant as a quote. */
export const MAX_QUOTE_CHARS = 2000
/** One comment's own words. */
export const MAX_COMMENT_CHARS = 2000
/** Room under the protocol's inline text limit (64 KiB) for the rest of the message; the same budget the review message keeps. */
export const MAX_MESSAGE_CHARS = 60_000
/** The most the envelope wording settings may hold (the profile validates the same bound). */
export const MAX_WORDING_CHARS = 1200

export type ReplyComment = {
  /** Stable while the comment lives: the chip number is its position, this is what survives a reorder. */
  id: number
  /** The passage as the terminal copies it today (`bodyText`): plain, wrapped lines rejoined. */
  quote: string
  text: string
  /** The assistant message the passage came from; absent once the message is gone (a compaction) and the quote is all that is left. */
  itemId?: string
  /** Added by code (an extension), about something that is not an answer (a diff hunk, a file): the wire says `context`, never `earlier answer`. */
  other?: true
  /** The images and files that go with it: each has its token in `text` (`[Image #1]`), which is what ties it to this comment on the wire. */
  attachments?: readonly PendingAttachment[]
}

export const TAG = "mendcode_comments"
export const PREFACE = "Comments on your answer. Each <comment> has a verbatim <quote> and my comment on it: answer each by number. A <note> is general."

/** The envelope and entry templates the built-in wording is made of. Placeholders are `{name}`; everything else is literal text. */
export const DEFAULT_ENVELOPE = `<${TAG} count="{count}">\n${PREFACE}\n\n{comments}\n{note}\n</${TAG}>`
export const DEFAULT_ENTRY = '<comment n="{n}" of="{of}">\n<quote{cut}>\n{quote}\n</quote>\n{text}\n</comment>'
/** What each placeholder is, for the settings page and the docs. */
export const ENVELOPE_PLACEHOLDERS = { count: "how many comments", comments: "every comment, one entry template each (required)", note: "the general text as a <note> block, or nothing", note_text: "the general text alone" } as const
export const ENTRY_PLACEHOLDERS = { n: "the comment's number", of: "last answer, earlier answer, or context (added by an extension)", quote: "the verbatim passage inside a fence no line of it can close (required)", cut: ' ` cut="N"` when the quote was cut, else nothing', text: "the user's words (required)" } as const

/** A fence for `text` that no line of it can close: backticks, one more than the longest run inside (three at least). */
export function fenceFor(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((run) => run[0].length))
  return "`".repeat(Math.max(3, longest + 1))
}

const FORMAT_TAGS = ["comment", "note", "quote", TAG]
const tagPattern = (names: readonly string[]) => new RegExp(`<(/?)(\\\\*)(${names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\w-])`, "gi")
const FORMAT_PATTERN = tagPattern(FORMAT_TAGS)
const UNESCAPE_PATTERN = /<(\/?)\\(\\*)(comment|note|quote|mendcode_comments)(?![\w-])/gi

/** The tag names a template writes, so words typed by the user cannot close any of them either. */
export const tagsOf = (...templates: readonly string[]): string[] => [...new Set(templates.flatMap((template) => [...template.matchAll(/<\/?([A-Za-z][\w:-]*)/g)].map((match) => match[1]!.toLowerCase())))]

/**
 * The user's own words with every tag of the format defused (`</comment>` becomes `</\comment>`, and one written so gets one backslash more), so nothing typed can close a block
 * early. `extra` adds the tags of a custom wording; matching ignores case.
 */
export function escapeTags(text: string, extra: readonly string[] = []): string {
  const names = [...new Set([...FORMAT_TAGS, ...extra.map((name) => name.toLowerCase())])]
  return text.replace(names.length === FORMAT_TAGS.length ? FORMAT_PATTERN : tagPattern(names), (_all, slash: string, already: string, name: string) => `<${slash}\\${already}${name}`)
}
const unescapeTags = (text: string) => text.replace(UNESCAPE_PATTERN, "<$1$2$3")

/**
 * A comments message with every quote blanked out, character for character: where the token of an attachment is looked for, since a
 * passage may quote the very same words (`[notes.txt]`).
 */
export function withoutQuotes(message: string, comments: readonly ReplyComment[]): string {
  let out = message
  for (const comment of comments) {
    const { text } = cutQuote(comment.quote)
    const fence = fenceFor(text)
    out = out.replace(`${fence}\n${text}\n${fence}`, (block) => " ".repeat(block.length))
  }
  return out
}

const clean = (text: string) => text.replace(/\r\n?/g, "\n").trim()

/** `quote` cut to the limit, and how many characters that dropped. */
export function cutQuote(quote: string): { text: string; cut: number } {
  const text = clean(quote)
  return text.length > MAX_QUOTE_CHARS ? { text: text.slice(0, MAX_QUOTE_CHARS).trimEnd(), cut: text.length - MAX_QUOTE_CHARS } : { text, cut: 0 }
}

/** The words a comment may hold: a bound, and control characters other than a line break dropped. */
export const commentText = (text: string) => printable(text).slice(0, MAX_COMMENT_CHARS)
const printable = (text: string) => clean(text).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")

/** The wording a user may replace. Empty or undefined is the built-in one. */
export type CommentWording = { envelope?: string | undefined; entry?: string | undefined }

/** A setting holds one line: `\n` in it is a line break in the template. */
export const expandBreaks = (template: string) => template.replace(/\\n/g, "\n")

/** What is wrong with a wording, in the words of the settings page; empty when it can be used. */
export function wordingProblems({ envelope, entry }: CommentWording): string[] {
  const problems: string[] = []
  const check = (name: string, template: string | undefined, required: readonly string[]) => {
    if (!template) return
    if (template.length > MAX_WORDING_CHARS) problems.push(`${name}: at most ${MAX_WORDING_CHARS} characters`)
    if (/[\x00-\x08\x0b-\x1f\x7f\x1b]/.test(template)) problems.push(`${name}: no control characters`)
    for (const token of required) if (!template.includes(`{${token}}`)) problems.push(`${name}: needs {${token}}`)
  }
  check("template", envelope, ["comments"])
  check("entry", entry, ["quote", "text"])
  return problems
}

/** The built-in wording where a custom one is missing or unusable. */
export function usableWording(wording: CommentWording | undefined): { envelope: string; entry: string } {
  const problems = wording ? wordingProblems(wording) : []
  const envelope = wording?.envelope && !problems.some((problem) => problem.startsWith("template")) ? expandBreaks(wording.envelope) : DEFAULT_ENVELOPE
  const entry = wording?.entry && !problems.some((problem) => problem.startsWith("entry")) ? expandBreaks(wording.entry) : DEFAULT_ENTRY
  return { envelope, entry }
}

/** One pass over `template`: each `{name}` is replaced by its value, and a value is never read again, so nothing typed can add a placeholder. `at` is where each value starts. */
function fill(template: string, values: Readonly<Record<string, string>>): { text: string; at: Record<string, number> } {
  const at: Record<string, number> = {}
  let grown = 0
  const text = template.replace(/\{(\w+)\}/g, (all, name: string, from: number) => {
    const value = values[name]
    if (value === undefined) return all
    at[name] ??= from + grown
    grown += value.length - all.length
    return value
  })
  return { text, at }
}

/** Entries joined by line breaks, and where the words of each one stand in the whole, which starts at `from`. */
function joined(entries: ReadonlyArray<{ text: string; words: Span }>, from = 0): { text: string; words: Span[] } {
  let at = from
  const words = entries.map((entry) => {
    const span = { from: at + entry.words.from, to: at + entry.words.to }
    at += entry.text.length + 1
    return span
  })
  return { text: entries.map((entry) => entry.text).join("\n"), words }
}

/** The entry the saved draft uses: the wire's, plus the message the comment is on. */
const DRAFT_ENTRY = DEFAULT_ENTRY.replace('of="{of}">', 'of="{of}"{item}>')

type Built = { quote: string; cut: number; text: string; of: string; item?: string | undefined }

function entryText(template: string, tags: readonly string[], n: number, comment: Built): { text: string; words: Span } {
  const fence = fenceFor(comment.quote)
  const words = escapeTags(comment.text, tags)
  const { text, at } = fill(template, { n: String(n), of: comment.of, quote: `${fence}\n${comment.quote}\n${fence}`, cut: comment.cut ? ` cut="${comment.cut}"` : "", text: words, item: comment.item ? ` item="${comment.item.replace(/[^\w.:-]/g, "")}"` : "" })
  return { text, words: { from: at.text!, to: at.text! + words.length } }
}

export const CONTEXT_OF = "context"
const ofOf = (comment: ReplyComment, lastItemId: string | undefined) => (comment.other ? CONTEXT_OF : comment.itemId !== undefined && comment.itemId === lastItemId ? "last answer" : "earlier answer")

function prepared(comment: ReplyComment, lastItemId: string | undefined): Built {
  const quote = cutQuote(comment.quote)
  // A comment with no message left (a compaction took it) is certainly not on the newest answer.
  return { quote: quote.text, cut: quote.cut, text: commentText(comment.text), of: ofOf(comment, lastItemId), ...(comment.itemId !== undefined ? { item: comment.itemId } : {}) }
}

/**
 * The one message a send produces: every comment as its own block (a verbatim quote inside a fence longer than anything in it, then the
 * comment), the general text last. `lastItemId` is the newest assistant message: a comment on an older one says so, since a model that
 * is shown "your answer" would otherwise look for the passage in the wrong place. `wording` replaces the built-in envelope or entry
 * template (an unusable one is ignored). Empty when there is nothing to send.
 */
export const buildCommentMessage = (input: MessageParts): string => layoutCommentMessage(input).message

type MessageParts = { comments: readonly ReplyComment[]; general?: string; lastItemId?: string | undefined; wording?: CommentWording | undefined }

/** The same message, and where the words of each comment and the general text stand in it: the token of a file is looked for only among the words it goes with. */
export function layoutCommentMessage({ comments, general = "", lastItemId, wording }: MessageParts): { message: string; words: Span[]; note?: Span | undefined } {
  const note = clean(general)
  if (comments.length === 0) return { message: note, words: [], note: { from: 0, to: note.length } }
  const { envelope, entry } = usableWording(wording)
  const tags = tagsOf(envelope, entry)
  const entries = comments.map((comment, index) => entryText(entry, tags, index + 1, prepared(comment, lastItemId)))
  const escaped = escapeTags(note, tags)
  // A placeholder line with nothing to say leaves no empty line behind.
  const shown = envelope.split("\n").filter((line) => note || !/^\{(note|note_text)\}$/.test(line.trim())).join("\n")
  const { text, at } = fill(shown, { count: String(comments.length), comments: joined(entries).text, note: note ? `<note>\n${escaped}\n</note>` : "", note_text: escaped })
  const noteAt = at.note !== undefined ? at.note + "<note>\n".length : at.note_text
  return { message: text, words: joined(entries, at.comments).words, note: noteAt === undefined ? undefined : { from: noteAt, to: noteAt + escaped.length } }
}

/**
 * The comments and the draft as the saved draft keeps them: the wire format with `draft="1"` on the envelope, each comment's message
 * (`item`) and, when they were set aside with ctrl+c, `parked="1"`. Fixed wording, whatever the settings say. The comment being typed is
 * kept whole, however long (a paste may be in it). Only when the whole would not fit the draft's limit are the note and then that comment
 * cut, never the closing tags; a quarter of the limit stays the note's.
 */
export const buildCommentDraft = (input: DraftParts): string => layoutCommentDraft(input).text

type DraftParts = { comments: readonly ReplyComment[]; draft: string; parked: boolean; lastItemId?: string | undefined; typing?: TypingComment | undefined; limit: number }

/** The same text, where the words of each comment (the one being typed is the last) and the draft stand in it, and whether anything was cut. */
export function layoutCommentDraft({ comments, draft, parked, lastItemId, typing, limit }: DraftParts): { text: string; words: Span[]; note: Span; cut: boolean } {
  // As it was typed and pasted, the spaces at its ends too: a paste in it must come back character for character.
  let words = typing?.text.trim() ? typing.text.replace(/\r\n?/g, "\n") : ""
  if (comments.length === 0 && !words) return { text: draft, words: [], note: { from: 0, to: draft.length }, cut: false }
  const blocks = comments.map((comment, index) => entryText(DRAFT_ENTRY, FORMAT_TAGS, index + 1, prepared(comment, lastItemId)))
  // A comment still being typed is one more entry; its `of` says so, and an older terminal restores it as an ordinary comment.
  const typed = typing && words ? { ...prepared({ id: 0, quote: typing.quote, text: "", ...(typing.itemId !== undefined ? { itemId: typing.itemId } : {}) }, lastItemId), of: typing.edit !== undefined ? `${TYPING_OF}:${typing.edit}` : TYPING_OF } : undefined
  const kept = blocks.length
  const type = () => { if (typed) blocks[kept] = entryText(DRAFT_ENTRY, FORMAT_TAGS, kept + 1, { ...typed, text: words }) }
  type()
  const open = `<${TAG} count="${blocks.length}" draft="1"${parked ? ' parked="1"' : ""}${typed ? pastesAttribute(typing!, words) : ""}>`
  const close = `</${TAG}>`
  const wrapped = () => [open, ...blocks.map((block) => block.text), close].join("\n").length + "\n<note>\n\n</note>".length
  let fixed = wrapped()
  const most = limit - Math.min(draft.length, limit >> 2)
  let cut = typed !== undefined && fixed > most
  for (let pass = 0; pass < 4 && typed && fixed > most; pass++) {
    words = words.slice(0, Math.max(0, words.length - (fixed - most)))
    type()
    fixed = wrapped()
  }
  const body = joined(blocks, open.length + 1)
  // Added once the typed words are settled, so it never cuts them; left out where it would push the closing tag past the limit.
  const files = filesLine([...comments, ...(typed ? [{ text: words, attachments: typing!.attachments }] : [])])
  const end = files && fixed + files.length < most ? [files, close] : [close]
  if (end.length > 1) fixed += files.length + 1
  const assemble = (room: number) => [open, body.text, ...(draft.trim() ? ["<note>", escapeTags(draft.slice(0, room)), "</note>"] : []), ...end].join("\n")
  let room = Math.max(0, limit - fixed)
  let out = assemble(room)
  cut ||= room < draft.length
  // Escaping adds a backslash per defused tag: cut a little more until the whole fits.
  for (let pass = 0; pass < 3 && out.length > limit; pass++) {
    room = Math.max(0, room - (out.length - limit))
    out = assemble(room)
  }
  return { text: out, words: body.words, note: { from: Math.min(out.length, open.length + body.text.length + "\n\n<note>\n".length), to: out.length }, cut }
}

/**
 * Which stretches of the comment being typed were pasted, as an attribute of the draft's envelope (any version reads past it): a hash of
 * the words, then `from-to` of each paste.
 */
const pastesAttribute = ({ text, pastes }: TypingComment, words: string): string =>
  pastes?.length && words === text ? ` pastes="${hashOf(words)}:${pastes.map(({ from, to }) => `${from}-${to}`).join(",")}"` : ""
const hashOf = (words: string) => Bun.hash(words).toString(36)

/** The pastes of that attribute; none when the words are not the ones it was written for (cut to fit, or a secret masked in them) or one stretch is wrong: what was typed is never taken for a paste. */
function pastesIn(draft: string, words: string): Span[] {
  const found = /^<mendcode_comments [^<>\n]* pastes="(\w+):(\d+-\d+(?:,\d+-\d+)*)"/.exec(draft)
  if (found?.[1] !== hashOf(words)) return []
  const spans = found[2]!.split(",").map((pair) => { const [from, to] = pair.split("-").map(Number); return { from: from!, to: to! } })
  return spans.every(({ from, to }, index) => from >= (spans[index - 1]?.to ?? 0) && from < to && to <= words.length) ? spans : []
}

/** The most of a draft that the line about its files may take. */
export const MAX_DRAFT_FILE_DATA = 16_384

/**
 * A file that goes by its path has no stored copy for the draft's attachments: what it is rides in the envelope, with its entry's index,
 * on a last line of its own so a preview of the draft's start does not spend itself on it. It is plain JSON: the daemon masks the secrets
 * it knows as they are or as JSON holds them, not in any other encoding. A file with a secret seen here is left out, and one that spells
 * the envelope's own tag. The whole line is the JSON, so a path may hold angle brackets.
 */
function filesLine(entries: ReadonlyArray<{ text: string; attachments?: readonly PendingAttachment[] | undefined }>): string {
  const clear = (value: string) => redactSecrets(value).text === value && !value.includes(TAG)
  const files = entries.flatMap(({ text, attachments = [] }, index) => liveAttachments(attachments, text).flatMap((item) => item.kind === "file" && clear(item.name) && clear(item.path) && clear(item.type) ? [[index, item.name, item.path, item.size, item.type, item.label]] : []))
  const line = files.length ? `<files>${JSON.stringify(files)}</files>` : ""
  return line.length <= MAX_DRAFT_FILE_DATA ? line : ""
}

const MASKED = /‹(?:secret:\d+|env:[^›]*)›|\[redacted:[^\]]*\]/
/** A field of a stored file that can be used: no control character, which would add lines to what is sent, and nothing masked. */
const usable = (value: unknown): value is string => typeof value === "string" && !/[\x00-\x1f\x7f]/.test(value) && !MASKED.test(value)

const namedBy = (file: string, name: string) => file.split(/^(?:[A-Za-z]:|\\\\)/.test(file) ? /[\\/]/ : "/").pop() === name

/**
 * The files of that line, by entry. One that is not there or cannot be read is left out: its token stays, and the restore says it did not
 * come back. The envelope may be pasted text, so only a token the program writes for that very file counts,
 * and only with a path that ends in that name: the token does not show the path.
 */
function filesIn(draft: string): PendingAttachment[][] {
  const found = /\n<files>(.+)<\/files>\n<\/mendcode_comments>\s*$/.exec(draft)
  const entries: PendingAttachment[][] = []
  if (!found) return entries
  try {
    for (const [index, name, path, size, type, label] of JSON.parse(found[1]!)) {
      if (Number.isInteger(index) && index >= 0 && usable(name) && usable(path) && usable(type) && Number.isInteger(size) && size >= 0 && usable(label) && isFileToken(label, name, size) && namedBy(path, name)) (entries[index] ??= []).push({ kind: "file", name, path, size, type, label })
    }
  } catch {}
  return entries
}

/**
 * Which comment of a stored message or draft each of its files goes with: its index, or -1 for one that stands outside every comment.
 * Undefined when the file does not say where it stands (an older draft): its token is then looked for.
 */
export function commentPlaces(message: string, refs: readonly BlobRef[]): Array<number | undefined> {
  const words: Span[] = []
  return refs.length && parseCommentMessage(message, words) ? placesIn(message, words, refs) : []
}
const placesIn = (message: string, words: readonly Span[], refs: ReadonlyArray<Pick<BlobRef, "at" | "label">>): Array<number | undefined> =>
  refs.map(({ at, label }) => at === undefined || !label || !message.startsWith(label, at - label.length) ? undefined : words.findIndex((span) => at > span.from && at <= span.to))

/** A comment typed and not added yet: its passage, its words so far and, when it edits comment number `edit`, which. */
export type TypingComment = { quote: string; text: string; /** What of `text` was pasted under a label. */ pastes?: Span[] | undefined; attachments?: readonly PendingAttachment[] | undefined; itemId?: string | undefined; edit?: number | undefined }
const TYPING_OF = "typing"

export type ParsedComment = { n: number; of: string; quote: string; cut: number; text: string; item?: string }
export type ParsedComments = { comments: ParsedComment[]; note: string; /** Text before and after the envelope in the same message (an editor selection, a pasted file): shown as it is. */ head?: string; tail?: string; /** Only a draft: the comments were set aside with ctrl+c. */ parked?: boolean; draft?: boolean }

/** How the built-in draws a sent set (the `commentSentLayout` and `commentCollapse` settings), carried on the view model with the parts. */
export type SentLook = { layout: "stack" | "rail" | "inline"; collapse: number }

/** The envelope's parts in the form a view model carries them (readonly), or nothing when `text` is not one. */
export const commentsOf = (text: string, look?: SentLook, files: ReadonlyArray<Pick<BlobRef, "at" | "label">> = []): { comments?: ParsedComments & Partial<SentLook> & { places?: Array<number | undefined> } } => {
  const words: Span[] = []
  const comments = parseCommentMessage(text, files.length ? words : undefined)
  return comments ? { comments: { ...comments, ...look, ...(files.length ? { places: placesIn(text, words, files) } : {}) } } : {}
}

/** The inverse of `buildCommentMessage`; undefined for any text that is not one (the transcript then draws it as an ordinary message). `words` takes where each comment's own words stand. */
export function parseCommentMessage(message: string, words?: Span[]): ParsedComments | undefined {
  const all = message.replace(/\r\n?/g, "\n").split("\n")
  const start = all.findIndex((line) => /^<mendcode_comments(?: [^<>\n]*)?>$/.test(line))
  if (start < 0) return undefined
  const lines = all.slice(start)
  const comments: ParsedComments["comments"] = []
  let note = ""
  let at = 1
  let finish = -1
  while (at < lines.length) {
    const line = lines[at]!
    if (line === `</${TAG}>`) {
      finish = at
      break
    }
    const head = /^<comment n="(\d+)" of="([^"]*)"(?: item="([^"]*)")?>$/.exec(line)
    if (head) {
      const open = /^<quote(?: cut="(\d+)")?>$/.exec(lines[at + 1] ?? "")
      const fence = lines[at + 2]
      if (!open || !fence || !/^`{3,}$/.test(fence)) return undefined
      let close = at + 3
      while (close < lines.length && lines[close] !== fence) close++
      if (lines[close + 1] !== "</quote>") return undefined
      let end = close + 2
      while (end < lines.length && lines[end] !== "</comment>") end++
      if (end >= lines.length) return undefined
      comments.push({ n: Number(head[1]), of: head[2]!, quote: lines.slice(at + 3, close).join("\n"), cut: Number(open[1] ?? 0), text: unescapeTags(lines.slice(close + 2, end).join("\n")), ...(head[3] ? { item: head[3] } : {}) })
      if (words) {
        const from = all.slice(0, start + close + 2).reduce((sum, each) => sum + each.length + 1, 0)
        words.push({ from, to: from + lines.slice(close + 2, end).join("\n").length })
      }
      at = end + 1
    } else if (line === "<note>") {
      const end = lines.indexOf("</note>", at)
      if (end < 0) return undefined
      note = unescapeTags(lines.slice(at + 1, end).join("\n"))
      at = end + 1
    } else at++
  }
  if (finish < 0 || (!comments.length && !note)) return undefined
  const header = lines[0]!
  const head = all.slice(0, start).join("\n").trim()
  const tail = lines.slice(finish + 1).join("\n").trim()
  return { comments, note, ...(head ? { head } : {}), ...(tail ? { tail } : {}), ...(header.includes(' parked="1"') ? { parked: true } : {}), ...(header.includes(' draft="1"') ? { draft: true } : {}) }
}

const replyComment = (comment: ParsedComment, index: number, itemId: string | undefined): ReplyComment => ({ id: index + 1, quote: comment.quote, text: comment.text, ...(itemId ? { itemId } : {}), ...(comment.of === CONTEXT_OF ? { other: true as const } : {}) })

export type CommentDraft = { comments: ReplyComment[]; draft: string; parked: boolean; typing?: TypingComment }

/** A saved draft's comments, when all its text is the draft envelope; undefined for ordinary text, one pasted among other words included (the text is then the whole draft). */
export function parseCommentDraft(text: string): CommentDraft | undefined {
  const parsed = parseCommentMessage(text)
  if (!parsed?.draft || parsed.head || parsed.tail || !parsed.comments.length) return undefined
  const isTyping = (comment: ParsedComment) => comment.of === TYPING_OF || comment.of.startsWith(`${TYPING_OF}:`)
  const typed = parsed.comments.find(isTyping)
  const edit = typed && typed.of.length > TYPING_OF.length ? Number(typed.of.slice(TYPING_OF.length + 1)) : undefined
  const pastes = typed ? pastesIn(text, typed.text) : []
  const files = filesIn(text)
  // A file no token of its comment names would be sent without being seen.
  const held = (comment: ParsedComment) => { const own = files[parsed.comments.indexOf(comment)]?.filter((file) => comment.text.includes(file.label!)); return own?.length ? { attachments: own } : {} }
  const typing = typed ? { quote: typed.quote, text: typed.text, ...held(typed), ...(pastes.length ? { pastes } : {}), ...(typed.item ? { itemId: typed.item } : {}), ...(edit !== undefined && Number.isInteger(edit) ? { edit } : {}) } : undefined
  const comments = parsed.comments.filter((comment) => !isTyping(comment)).map((comment, index) => ({ ...replyComment(comment, index, comment.item), ...held(comment) }))
  return { comments, draft: parsed.note, parked: parsed.parked === true, ...(typing ? { typing } : {}) }
}

/**
 * A message that was composed with comments (a queued one pulled back to edit), as the user composed it: the comments and the typed
 * text (any text around the envelope included). The wire names no message, so one on the `last answer` is tied to `lastItemId` again.
 * Undefined for any other text.
 */
export function parseSentComments(text: string, lastItemId: string | undefined): { comments: ReplyComment[]; text: string } | undefined {
  const parsed = parseCommentMessage(text)
  if (!parsed?.comments.length) return undefined
  return { comments: parsed.comments.map((comment, index) => replyComment(comment, index, comment.of === "last answer" ? lastItemId : comment.item)), text: [parsed.head, parsed.note, parsed.tail].filter(Boolean).join("\n\n") }
}

/** A message that may be an envelope as plain readable lines (history, a search hit, a draft preview); other text is returned unchanged. */
export function readableMessage(text: string, { quotes = true }: { quotes?: boolean } = {}): string {
  const parsed = parseCommentMessage(text)
  if (!parsed) return text
  const count = parsed.comments.length
  return [
    ...(count ? [`${count} ${count === 1 ? "comment" : "comments"}`] : []),
    ...parsed.comments.flatMap((comment) => [...(quotes ? [`> ${comment.quote.replace(/\s+/g, " ").trim()}`] : []), comment.text]),
    ...(parsed.note ? [count ? `note: ${parsed.note}` : parsed.note] : []),
  ].join("\n")
}

/** A one-line preview (the daemon's, cut at 160 characters) of a saved draft, whatever it holds: tags never show. */
export function readablePreview(preview: string): string {
  const count = /^<mendcode_comments count="(\d+)"/.exec(preview)
  if (!count) return preview
  const first = /<\/quote> ?(.*?) ?(?:<\/comment>|$)/.exec(preview)?.[1]?.trim()
  // The explanation line before the comments mentions `<note>` too: only the one after a closed comment is the note.
  const note = /<\/comment> ?<note> ?(.*?) ?(?:<\/note>|$)/.exec(preview)?.[1]?.trim()
  const n = Number(count[1])
  return [`${n} ${n === 1 ? "comment" : "comments"}`, note || first].filter(Boolean).join(" · ")
}

/**
 * Any stored text (a full message, or a preview the daemon cut) that may be an envelope, as lines a person can read; other text is
 * returned unchanged. The one entry point for history, search hits, the drafts list and the session list.
 */
export function readableText(text: string, options: { quotes?: boolean } = {}): string {
  if (!text.includes("<mendcode_comments")) return text
  return parseCommentMessage(text) ? readableMessage(text, options) : readablePreview(text)
}

/** A passage of the answer the keyboard walk can stop on. `number` is the option's own number in a numbered list. */
export type ReplyUnit = { kind: "paragraph" | "item" | "option" | "code"; text: string; number?: number }

/** The units of an answer's Markdown, in reading order: paragraphs, list items, numbered options (with their numbers) and code blocks. */
export function replyUnits(markdown: string): ReplyUnit[] {
  const units: ReplyUnit[] = []
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n")
  let paragraph: string[] = []
  const flush = () => {
    if (paragraph.length) units.push({ kind: "paragraph", text: paragraph.join(" ").replace(/\s+/g, " ").trim() })
    paragraph = []
  }
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at]!
    const fence = /^\s*(`{3,}|~{3,})/.exec(line)
    if (fence) {
      flush()
      const body: string[] = []
      for (at++; at < lines.length && !lines[at]!.trimStart().startsWith(fence[1]!); at++) body.push(lines[at]!)
      if (body.length) units.push({ kind: "code", text: body.join("\n") })
      continue
    }
    const option = /^\s*(\d+)[.)]\s+(.*)$/.exec(line)
    const item = /^\s*[-*+]\s+(.*)$/.exec(line)
    if (option || item) {
      flush()
      const parts = [(option?.[2] ?? item?.[1])!]
      while (at + 1 < lines.length && /^\s{2,}\S/.test(lines[at + 1]!) && !/^\s*(\d+[.)]|[-*+])\s/.test(lines[at + 1]!)) parts.push(lines[++at]!.trim())
      units.push(option ? { kind: "option", text: parts.join(" "), number: Number(option[1]) } : { kind: "item", text: parts.join(" ") })
    } else if (!line.trim()) flush()
    else paragraph.push(line.trim())
  }
  flush()
  return units
}

const squeeze = (text: string) => text.replace(/\s+/g, "")

/**
 * The drawn rows `[from, to]` that show `quote`, searched with every space and line break ignored, so a wrapped paragraph, a list
 * marker or a code block's bar does not matter. `after` skips rows already taken by an earlier hit. Undefined when the passage is not
 * on screen (scrolled away, folded, or gone after a compaction): the comment keeps its quote and loses only its mark.
 */
export function locateQuote({ rows, quote, after = 0 }: { rows: readonly string[]; quote: string; after?: number }): { from: number; to: number } | undefined {
  const needle = squeeze(quote)
  if (!needle) return undefined
  let hay = ""
  const owner: number[] = []
  rows.forEach((row, index) => {
    if (index < after) return
    // A code block's bar is part of the drawing, not of the quote.
    for (const char of squeeze(row.replace(/^\s*[│┃]/, ""))) {
      hay += char
      owner.push(index)
    }
  })
  const start = hay.indexOf(needle)
  return start < 0 ? undefined : { from: owner[start]!, to: owner[start + needle.length - 1]! }
}
