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
  // An edit shares the original's tokens. Keep the original ref for cancel; `editedAttachments` gives it back to the edit on restore.
  const original = view.typing?.edit ? view.files[view.typing.edit - 1] : undefined
  const files = original ? typed.images.filter(ref => !ref.label || !original.some(old => old.label === ref.label && old.sha256 === ref.sha256)) : typed.images
  return { text, images: [...own, ...placeRefs(view.aside ?? [], text, note), ...placeRefs(files, text, view.typing ? words[view.comments.length] : note)], cut }
}

/**
 * Two drafts of one chat as one. Comments are taken apart and written again: with words appended to it, the envelope would come back
 * as raw text. Each file stays with the comment, or the prompt, it was in.
 */
function bothDrafts(old: DraftContent, typed: DraftContent): DraftContent {
  const sides = [old, typed].map((content) => ({ content, saved: parseCommentDraft(content.text) }))
  const [a, b] = [sides[0]!.saved, sides[1]!.saved]
  if (!a && !b) return { text: `${old.text}\n\n${typed.text}`, images: [...old.images, ...typed.images] }
  // One comment can be left being typed; another one becomes an ordinary comment.
  const typing = b?.typing ?? a?.typing
  const other: ReplyComment[] = b?.typing && a?.typing ? [{ id: 0, quote: a.typing.quote, text: a.typing.text, ...(a.typing.itemId ? { itemId: a.typing.itemId } : {}), ...(a.typing.attachments ? { attachments: [...a.typing.attachments] } : {}) }] : []
  const first = [...(a?.comments ?? []), ...other]
  const comments = [...first, ...(b?.comments ?? [])]
  const draft = sides.map(({ content, saved }) => saved ? saved.draft : content.text).filter((text) => text.trim()).join("\n\n")
  const edit = b?.typing?.edit
  const { text, words, note } = layoutCommentDraft({ comments, draft, parked: [a, b].every((saved) => saved?.parked !== false), typing: edit === undefined ? typing : { ...typing!, edit: edit + first.length }, limit: MAX_DRAFT_CHARS })
  const placed = sides.flatMap(({ content, saved }, side) => {
    const places = saved ? commentPlaces(content.text, content.images) : []
    return content.images.map((ref, index) => {
      const at = places[index]
      if (at === undefined || at < 0) return { ref, at: -1 }
      // Where this comment of one side stands among all of them; the one being typed is the last.
      if (at === saved!.comments.length) return { ref, at: side === 1 || !b?.typing ? comments.length : a!.comments.length }
      return { ref, at: side === 1 ? first.length + at : at }
    })
  })
  const images = [...new Set(placed.map((each) => each.at))].flatMap((at) => placeRefs(placed.filter((each) => each.at === at).map((each) => each.ref), text, words[at] ?? note))
  return { text, images }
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
  /** The draft the one prompt already has, brought back or saved from it since its session was opened: asked for again (the start asks twice), there is nothing to bring back. */
  let here: { sessionId: SessionId; key: string } | undefined
  let timer: unknown
  let queued: { sessionId: SessionId; content: DraftContent; key: string } | undefined
  /** Saves sent and not yet answered, so quitting or a closing terminal can wait for them. */
  const inFlight = new Map<Promise<unknown>, SessionId>()
  /** What was last sent for a session while a save of it is unanswered. */
  const unanswered = new Map<SessionId, DraftContent>()
  /**
   * Sessions just opened whose saved draft has not come back yet: their prompt is empty only because it is still loading, so an
   * empty prompt there (leaving again before a long chat finished opening) must not take the draft away. Typing ends the wait.
   */
  const restoring = new Set<SessionId>()
  /**
   * A chat opening: its draft is asked for at once, before anything typed there is saved over it, and handed out by `restore`.
   * `typed` is what was written meanwhile, `touched` whether any of it was sent.
   */
  const opened = new Map<SessionId, { draft: Promise<DraftContent | undefined>; typed?: DraftContent | undefined; touched: boolean }>()

  /** A draft of a chat left unread that is still being put together with what was typed there. */
  const merging = new Map<SessionId, Promise<DraftContent | undefined>>()

  /** What a chat holds: what is being put together for it, else a save still unanswered, else what the daemon says. */
  const held = (sessionId: SessionId) => merging.get(sessionId) ?? (unanswered.has(sessionId) ? Promise.resolve(unanswered.get(sessionId)) : read(sessionId))

  /** What the daemon holds for a session; undefined when it has none or does not say. */
  async function read(sessionId: SessionId): Promise<DraftContent | undefined> {
    const reply = await input.send({ type: "draft.get", sessionId }).catch(() => undefined)
    const draft = reply?.ok ? (reply.result?.draft as { text?: unknown; attachments?: unknown } | undefined) : undefined
    if (!draft || typeof draft.text !== "string") return undefined
    return { text: draft.text, images: Array.isArray(draft.attachments) ? (draft.attachments as BlobRef[]) : [] }
  }

  /** A chat left before its draft was handed out, with something typed there: both texts stay, as one draft. */
  function keepBoth(except?: SessionId) {
    for (const [sessionId, entry] of opened) {
      if (sessionId === except) continue
      opened.delete(sessionId)
      restoring.delete(sessionId)
      // Nothing typed or saved over it: the daemon holds what it held.
      if (!entry.typed && !entry.touched) continue
      const result = entry.draft.then((old) => {
        const typed = entry.typed
        if (!old || blank(old) || (typed && keyOf(old) === keyOf(typed))) return typed
        // What was typed and then erased or sent took the old draft along, unseen: it goes back alone.
        const both = typed ? bothDrafts(old, typed) : old
        // Opened again and typed in meanwhile: that chat's own `restore` hands `both` out.
        if (!opened.get(sessionId)?.typed) save(sessionId, both, keyOf(both), true)
        return both
      })
      merging.set(sessionId, result)
      void result.finally(() => { if (merging.get(sessionId) === result) merging.delete(sessionId) })
    }
    return [...merging.values()]
  }

  /** `late`: written for a chat already left, so it is not what the prompt holds. */
  function save(sessionId: SessionId, content: DraftContent, key: string, late = false) {
    const entry = opened.get(sessionId)
    if (entry && !late) entry.touched = true
    saved.set(sessionId, key)
    if (!late) here = { sessionId, key }
    const put = (files: number) => input.send({ type: "draft.set", sessionId, text: content.text.slice(0, MAX_DRAFT_CHARS), ...(content.images.length ? { attachments: content.images.slice(0, files) } : {}) })
    const sent = put(MAX_MESSAGE_FILES).then(async (reply) => {
      // Not when something newer was saved meanwhile.
      if (reply.ok || content.images.length <= OLD_DRAFT_FILES || saved.get(sessionId) !== key) return
      if ((await put(OLD_DRAFT_FILES)).ok) input.onFilesCut?.(OLD_DRAFT_FILES)
    }).catch(() => undefined)
    inFlight.set(sent, sessionId)
    unanswered.set(sessionId, content)
    void sent.finally(() => {
      inFlight.delete(sent)
      if (![...inFlight.values()].includes(sessionId)) unanswered.delete(sessionId)
    })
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
      const entry = opened.get(sessionId)
      if (entry) entry.typed = key === EMPTY_KEY ? undefined : content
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
      await Promise.all(keepBoth())
      await Promise.all(inFlight.keys())
    },
    /** A session is being opened: until `restore` answers for it, an empty prompt there keeps its saved draft. */
    opening(sessionId: SessionId) {
      void Promise.all(keepBoth(sessionId))
      restoring.add(sessionId)
      here = undefined
      // Opened again before it finished: the first read is the one from before anything typed.
      if (!opened.has(sessionId)) opened.set(sessionId, { draft: held(sessionId), touched: false })
    },
    /** The saved draft of a session, remembered as saved so opening it does not write it back. Undefined when it has none, or the prompt already had it. */
    async restore(sessionId: SessionId): Promise<DraftContent | undefined> {
      const entry = opened.get(sessionId)
      // A quick return may overtake the save sent when leaving this chat: what that save holds is the draft. Waiting and then
      // asking would answer with whatever is typed meanwhile, and the draft would be gone.
      const content = await (entry ? entry.draft : held(sessionId))
      // Left and opened again while this was read: the newer opening answers for itself.
      const newer = opened.get(sessionId)
      if (newer && newer !== entry) return undefined
      opened.delete(sessionId)
      restoring.delete(sessionId)
      if (!content) return undefined
      // One an earlier version stored for an empty prompt: it holds nothing, so it goes instead of coming back.
      if (blank(content)) {
        if (!entry?.touched) save(sessionId, { text: "", images: [] }, EMPTY_KEY)
        return undefined
      }
      const key = keyOf(content)
      // Written over meanwhile: the daemon holds the newer text, and the caller keeps this one.
      if (entry?.touched) return here?.sessionId === sessionId && here.key === key ? undefined : content
      saved.set(sessionId, key)
      if (here?.sessionId === sessionId && here.key === key) return undefined
      here = { sessionId, key }
      return content
    },
  }
}
