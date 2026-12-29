import type { BlobRef, SessionId } from "@mendcode/protocol"
import { MAX_DRAFT_CHARS } from "@mendcode/protocol/wire"
import type { CommandInput, CommandReply } from "@mendcode/client"
import { commentPlaces, layoutCommentDraft, parseCommentDraft, type ReplyComment, type TypingComment } from "../view/reply-comments"
import { MAX_MESSAGE_FILES, placeRefs } from "../view/attachments"
import { draftSizeLabel } from "../view/session-label"

/** Quiet time after the last keystroke before the draft is saved. */
export const DRAFT_DEBOUNCE_MS = 400

export type DraftContent = { text: string; images: BlobRef[] }

/**
 * Pending comments (docs/editor.md) are saved inside the draft's text as the wire envelope with a few more attributes
 * (`buildCommentDraft`): no protocol field, so an older daemon stores and returns them as text, and an older terminal that restores
 * one gets an envelope it can send as it is. `view` says what the comments of a session are right now; the draft's own text is `draft`
 * while a comment is typed in its place, else the prompt's.
 */
export type CommentsView = { comments: readonly ReplyComment[]; parked: boolean; lastItemId?: string | undefined; draft?: string | undefined; typing?: TypingComment | undefined; /** The files of each comment, in the order of `comments`. */ files: BlobRef[][]; /** Those of the prompt a comment being typed replaced. */ aside?: BlobRef[] }
export type RestoredDraft = DraftContent & { comments?: { list: ReplyComment[]; parked: boolean; typing?: TypingComment; /** Which comment each image goes with (`commentPlaces`; the one being typed counts last). */ places: Array<number | undefined> } }

/**
 * An unsent draft of another session, as `draft.list` reports it (the preview is one line; the text comes from `draft.get`).
 * `chars` and `preview` are of what was typed, tokens such as `[Image #1]` left out; `attachments` and `images` say what came with it.
 * An older daemon sends no `images`: its drafts count as attachments.
 */
export type UnsentDraft = { sessionId: SessionId; title: string; chars: number; attachments: number; images?: number; preview: string; updatedAt: number }

/** `1.2k chars`, `340 chars`. */
export const charsLabel = (chars: number) => (chars >= 1000 ? `${(chars / 1000).toFixed(1).replace(/\.0$/, "")}k chars` : `${chars} chars`)

/** What a draft holds, as the notice says it: `340 chars`, `340 chars, 1 image`, `2 attachments`. */
export const draftSize = (draft: Pick<UnsentDraft, "chars" | "attachments" | "images">) => draftSizeLabel({ chars: draft.chars, attachments: draft.attachments, images: draft.images ?? 0 })

/** The size of a draft's content as the daemon would report it: the text without the tokens of its attachments, and what came with it. */
export function contentSize(content: DraftContent): Pick<UnsentDraft, "chars" | "attachments" | "images"> {
  const typed = content.images.reduce((rest, ref) => (ref.label ? rest.replace(ref.label, "") : rest), content.text)
  return { chars: typed.trim() === "" ? 0 : typed.length, attachments: content.images.length, images: content.images.filter((ref) => ref.mime.startsWith("image/")).length }
}

/** The start-up notice for unsent drafts; undefined when there are none. `key` is the restore key as the key-label system words it. */
export function unsentNotice(drafts: readonly UnsentDraft[], key: string): string | undefined {
  const first = drafts[0]
  if (!first) return undefined
  return drafts.length === 1 ? `Unsent draft saved (${draftSize(first)}) · ${key} restore` : `${drafts.length} unsent drafts saved · ${key} restores the newest · /drafts lists them`
}

/** Files a service from before `MAX_MESSAGE_FILES` takes in a draft: it refuses the whole draft when there are more. */
const OLD_DRAFT_FILES = 16
/** What is said when a draft was saved without all of it. */
const TEXT_CUT = "draft over 64 KB: saved truncated"
export const filesCut = (kept: number) => `a draft keeps ${kept} files: the others are not saved`

/** The draft of a prompt with comments: one text, and every file with the place its token has in it. */
function withComments(view: CommentsView, typed: DraftContent): DraftContent & { cut: boolean } {
  const { text, words, note, cut } = layoutCommentDraft({ comments: view.comments, draft: view.draft ?? typed.text, parked: view.parked, lastItemId: view.lastItemId, typing: view.typing, limit: MAX_DRAFT_CHARS })
  const own = view.files.flatMap((refs, index) => placeRefs(refs, text, words[index]))
  // While a comment is typed the editor's files are the comment's; the prompt's are the ones set aside.
  const aside = placeRefs(view.aside ?? [], text, note)
  const last = placeRefs(typed.images, text, view.typing ? words[view.comments.length] : note)
  if (own.length + aside.length + last.length <= MAX_MESSAGE_FILES) return { text, images: [...own, ...aside, ...last], cut }
  // Too many with both versions of the comment being edited: the files they share are saved once (`editedAttachments` gives them back).
  const before = view.typing?.edit === undefined ? [] : view.files[view.typing.edit - 1] ?? []
  return { text, images: [...own, ...aside, ...last.filter((ref) => !before.some((other) => other.sha256 === ref.sha256 && other.label === ref.label))], cut }
}

/** A prompt with no text but whitespace and no attachment is no draft. */
const blank = (content: DraftContent) => content.text.trim() === "" && content.images.length === 0

const keyOf = (content: DraftContent) => `${content.text}\u0000${content.images.map((ref) => `${ref.sha256}${ref.label ?? ""}`).join(",")}`
const EMPTY_KEY = keyOf({ text: "", images: [] })

/**
 * Keeps the prompt of the current session in the daemon while it is typed, so closing the terminal (or losing it)
 * does not lose it. Saves are debounced; clearing (after a submit) goes out at once so a sent prompt never comes back.
 */
export function createDraftSync(input: {
  send(command: CommandInput): Promise<CommandReply>
  delayMs?: number
  setTimer?: (run: () => void, ms: number) => unknown
  clearTimer?: (timer: unknown) => void
  /** The pending comments of a session, or undefined when it has none. */
  comments?: (sessionId: SessionId) => CommentsView | undefined
  /** An older service took the draft with only its first files. */
  onFilesCut?: (kept: number) => void
}) {
  const delayMs = input.delayMs ?? DRAFT_DEBOUNCE_MS
  const setTimer = input.setTimer ?? ((run, ms) => setTimeout(run, ms))
  const clearTimer = input.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>))
  /** What the daemon holds per session, as a comparison key. */
  const saved = new Map<SessionId, string>()
  /** The draft this prompt already had since its session was opened, brought back or saved from it: asked for again (the start asks twice), there is nothing to bring back. */
  const here = new Map<SessionId, string>()
  let timer: unknown
  let queued: { sessionId: SessionId; content: DraftContent; key: string } | undefined
  /** Saves sent and not yet answered, so quitting or a closing terminal can wait for them. */
  const inFlight = new Set<Promise<unknown>>()
  /**
   * Sessions just opened whose saved draft has not come back yet: their prompt is empty only because it is still loading, so an
   * empty prompt there (leaving again before a long chat finished opening) must not take the draft away. Typing ends the wait.
   */
  const restoring = new Set<SessionId>()

  function save(sessionId: SessionId, content: DraftContent, key: string) {
    saved.set(sessionId, key)
    here.set(sessionId, key)
    const put = (files: number) => input.send({ type: "draft.set", sessionId, text: content.text.slice(0, MAX_DRAFT_CHARS), ...(content.images.length ? { attachments: content.images.slice(0, files) } : {}) })
    const sent = put(MAX_MESSAGE_FILES).then(async (reply) => {
      // Not when something newer was saved meanwhile.
      if (reply.ok || content.images.length <= OLD_DRAFT_FILES || saved.get(sessionId) !== key) return
      if ((await put(OLD_DRAFT_FILES)).ok) input.onFilesCut?.(OLD_DRAFT_FILES)
    }).catch(() => undefined)
    inFlight.add(sent)
    void sent.finally(() => inFlight.delete(sent))
  }

  function cancel() {
    if (timer !== undefined) clearTimer(timer)
    timer = undefined
    queued = undefined
  }

  function flush() {
    const next = queued
    cancel()
    if (next) save(next.sessionId, next.content, next.key)
  }

  return {
    /** Called after each input: saves a changed prompt after a pause, or at once when it was emptied. What to say when it is over a limit and not all of it is kept. */
    changed(sessionId: SessionId, typed: DraftContent): string | undefined {
      const view = input.comments?.(sessionId)
      // A comment being typed is saved inside the envelope, never as the draft itself: `view.draft` is the prompt it replaced.
      const composed = view ? withComments(view, typed) : { ...typed, cut: false }
      const over = composed.cut || typed.text.length > MAX_DRAFT_CHARS ? TEXT_CUT : composed.images.length > MAX_MESSAGE_FILES ? filesCut(MAX_MESSAGE_FILES) : undefined
      // Spaces and line breaks alone are an empty prompt: they save no draft and take a saved one away.
      const content = blank(composed) ? { text: "", images: [] } : composed
      const key = keyOf(content)
      if (key === EMPTY_KEY && restoring.has(sessionId)) return undefined
      restoring.delete(sessionId)
      if (queued && queued.sessionId !== sessionId) flush()
      if ((saved.get(sessionId) ?? EMPTY_KEY) === key) {
        cancel()
        return over
      }
      if (key === EMPTY_KEY) {
        cancel()
        save(sessionId, content, key)
        return undefined
      }
      queued = { sessionId, content, key }
      // The first save of a prompt does not wait for a pause: the daemon gets a slow external agent ready while the rest is typed.
      if (timer !== undefined && (saved.get(sessionId) ?? EMPTY_KEY) === EMPTY_KEY) return over
      if (timer !== undefined) clearTimer(timer)
      timer = setTimer(flush, delayMs)
      return over
    },
    /** Saves a pending change now (before switching session or quitting). */
    flush,
    /** Saves a pending change now and resolves once the daemon has every save (a closing terminal or a quit waits for it). */
    async settled(): Promise<void> {
      flush()
      await Promise.all([...inFlight])
    },
    /** A session is being opened: until `restore` answers for it, an empty prompt there keeps its saved draft. */
    opening(sessionId: SessionId) {
      restoring.add(sessionId)
      here.delete(sessionId)
    },
    /** The saved draft of a session, remembered as saved so opening it does not write it back. Undefined when it has none, or the prompt already had it. */
    async restore(sessionId: SessionId): Promise<RestoredDraft | undefined> {
      const reply = await input.send({ type: "draft.get", sessionId }).finally(() => restoring.delete(sessionId))
      const draft = reply.ok ? (reply.result?.draft as { text?: unknown; attachments?: unknown } | undefined) : undefined
      if (!draft || typeof draft.text !== "string") return undefined
      const content: DraftContent = { text: draft.text, images: Array.isArray(draft.attachments) ? (draft.attachments as BlobRef[]) : [] }
      // One an earlier version stored for an empty prompt: it holds nothing, so it goes instead of coming back.
      if (blank(content)) {
        save(sessionId, { text: "", images: [] }, EMPTY_KEY)
        return undefined
      }
      const key = keyOf(content)
      saved.set(sessionId, key)
      if (here.get(sessionId) === key) return undefined
      here.set(sessionId, key)
      const comments = parseCommentDraft(draft.text)
      return comments ? { text: comments.draft, images: content.images, comments: { list: comments.comments, parked: comments.parked, ...(comments.typing ? { typing: comments.typing } : {}), places: commentPlaces(draft.text, content.images) } } : content
    },
  }
}
