import { expandPastes, livePastes, pasteLabel, type PendingPaste } from "../../view/paste-placeholders"
import { createCompositionMemory } from "../../view/composition-memory"
import type { AttachmentPasteResult, BlobRef, SessionId, SessionSummary } from "@mendcode/protocol"
import { truncateEnd } from "../../view/wrap"
import { claimAttachments, draftRefs, editedAttachments, liveAttachments, notRestored, pendingFromRefs, type PendingAttachment } from "../../view/attachments"
import { DIAGNOSTIC_COMMANDS, slashSuggestions, type SlashCommand } from "../../view/commands"
import { COMMIT_TEMPLATES } from "../../view/slash-aliases"
import { loadEditorLauncher, type EditorLauncher } from "../external-editor"
import { osc52Copy } from "../osc52"
import { contentSize, draftSize, unsentNotice, type DraftContent, type UnsentDraft } from "../drafts"
import { actionHint } from "../keymap"
import { commentPlaces, parseCommentDraft, readableMessage, type CommentDraft, type ReplyComment, type TypingComment } from "../../view/reply-comments"
import { customEmojiNames, emojiMentions, endsInShortcode, completedShortcode, findEmojiToken, loadEmojiTable, loadedEmojiTable } from "../../view/emoji-shortcodes"
import { graphemes } from "../../view/editor"
import { withoutUnfinished } from "@mendcode/protocol/unfinished"
import { featureOn } from "@mendcode/protocol/wire"
import { agentMentions, commandMentions, findMentionToken, findSlashToken, threadMentions, wantsThreads, type MentionEntry } from "../../view/mentions"
import { worthKeeping, type RecallEntry, type RecallKind } from "../../view/prompt-search"
import type { AppContext } from "./context"
import { fileAttachment } from "./paste-upload"
import { preload } from "../lazy-pages"

export function createPrompt(ctx: AppContext, actions: { extOn(): boolean; /** A saved workflow typed as `/name args`: started by the terminal, no model turn. */ runWorkflow(command: { name: string; args: string; kind: "script" | "plan" }): Promise<void>; setAside(put: (() => void) | undefined): boolean | undefined }) {
  const { input, state, drafts, editor, requestFrame, fail, say, stash, env } = ctx
  const { extOn } = actions

  /** Project/user commands from .mendcode/commands, loaded the first time the prompt starts with "/". */
  let customCommands: SlashCommand[] = []

  let customLoad: Promise<void> | undefined

  /** Saves the prompt as the session's draft after a pause (it survives a closed terminal). */
  /**
   * Pasted text goes in where the cursor is; a large one (`pasteSummary`, at least `pasteSummaryMinChars`) as a
   * `[Pasted Content N chars]` label the user can type around, which the message and the saved draft get as the whole text.
   */
  function insertPasted(text: string) {
    const clean = text.replace(/\r\n?/g, "\n")
    state.pastes = livePastes(state.pastes, editor.text)
    if (!state.tuiProfile.pasteSummary || clean.length < state.tuiProfile.pasteSummaryMinChars) return void editor.insert(clean)
    const label = pasteLabel(clean.length, state.pastes, [editor.text, clean, ...state.pastes.map((paste) => paste.text)].join("\n"))
    state.pastes.push({ label, text: clean })
    editor.insert(label)
  }

  /** The prompt as the model gets it: every paste label still in it replaced by its text. */
  const expandedPrompt = () => expandPastes(editor.text, livePastes(state.pastes, editor.text))

  /** How the messages of this run were composed (pastes, attachments): what lets a message brought back show as it was written. */
  const composition = createCompositionMemory()

  /**
   * `text` as a saved or sent message holds it (pastes expanded), its pastes remembered so the same text coming back into the
   * prompt shows them as chips again. For a prompt that is being left, a stash or a draft.
   */
  function expandedWith({ text, pastes }: { text: string; pastes: readonly PendingPaste[] }): string {
    const live = livePastes(pastes, text)
    if (live.length) composition.remember({ texts: [], pastes: live, attachments: [] })
    return expandPastes(text, live)
  }

  /**
   * The one way a past message's text goes back into the prompt: each large paste it holds is a chip again, and the prompt's pastes
   * follow (the ones already there stay, new labels never repeat theirs). Call it before the text is placed.
   */
  function chipped(text: string): string {
    const result = composition.rechip(text, state.pastes)
    state.pastes = result.pastes
    return result.text
  }

  /** The attachments a message of this run carried, for the same text coming back (undefined when this run did not compose it). */
  const composedAttachments = (text: string) => composition.attachmentsOf(text)

  /** A message just composed, with the pastes and attachments it was made of. */
  const rememberComposed = (message: Parameters<typeof composition.remember>[0]) => composition.remember(message)

  function syncDraft() {
    // A sub-agent's thread has a prompt of its own: the session's saved draft stays the conversation's.
    if (input.remote?.readOnly || state.page !== "chat" || state.editingScratch || state.agentView) return
    const cut = drafts.changed(state.sessionId, { text: expandedWith({ text: editor.text, pastes: state.pastes }), images: draftRefs(state.attachments, editor.text) })
    if (cut) state.notice = cut
  }

  const attachmentsOf = (images: BlobRef[]): PendingAttachment[] => pendingFromRefs(images)

  /** The attachments that belong to the prompt now (a deleted token took its attachment with it). */
  const liveOnes = () => liveAttachments(state.attachments, editor.text)

  /**
   * Adds an attachment to the prompt. With tokens on (`attachmentChips` inline or both) it also puts its token in the text at the
   * cursor, where the model will read it; with the chip row only (`above`) it waits after the text, except in a comment, whose files are
   * known by their token. `named` is what the token is made
   * from, when that is not what is sent (a text file stored as an attachment keeps its own name).
   */
  function addAttachment(item: PendingAttachment, named: PendingAttachment = item) {
    // A chat a hub owns gets the file while the prompt is still being written; the daemon ignores any other chat.
    if ((item.kind === "image" || item.kind === "document") && !input.remote) void input.send({ type: "attachment.stage", sessionId: state.sessionId, attachment: item.ref }).catch(() => {})
    // An answer to a question knows its images by their token, like a comment: the chip row is the prompt's.
    if (state.tuiProfile.attachmentChips === "above" && !ctx.comments.composing() && state.transcript.pendingRequests[0]?.kind !== "question") {
      state.attachments = [...state.attachments, item]
      previewAdded(item)
      return
    }
    const tokened = { ...item, label: ctx.comments.tokenFor(named) }
    state.attachments = [...state.attachments, tokened]
    editor.insertToken(tokened.label)
    syncDraft()
    previewAdded(tokened)
  }

  /** The preview of an image just added (image-preview.ts), loaded with the first one. */
  function previewAdded(item: PendingAttachment) {
    if (item.kind !== "image" || !state.tuiProfile.imagePreview) return
    const at = { text: editor.text, cursor: editor.cursorOffset }
    void import("./image-preview").then(({ createImagePreview }) => (state.imagePreview ??= createImagePreview(ctx)).added(item, at)).catch(() => {})
  }

  /** Everything typed in a saved draft: the prompt, its comments and the one that was being written. */
  function wordsOf(text: string, saved: CommentDraft | undefined): string {
    return saved ? [saved.draft, ...saved.comments.map((comment) => comment.text), saved.typing?.text ?? ""].filter(Boolean).join("\n") : text
  }

  /** The tokens of the files a saved draft's comments carry themselves. */
  const heldBy = (saved: CommentDraft | undefined): string[] => saved ? [...saved.comments, saved.typing].flatMap((comment) => (comment?.attachments ?? []).flatMap((item) => item.label ?? [])) : []

  /** Nothing typed, attached or commented: the only screen a saved draft goes back into. */
  const nothingHere = () => editor.isEmpty() && !state.attachments.length && !ctx.comments.composing() && !ctx.comments.store.count

  /**
   * Puts a saved draft on the screen as it was: the prompt, its comments (a parked set stays parked) and the one being typed, each
   * file with the text that has its token. The caller made sure no comments are there, and says with `saved` that the text is a draft's
   * envelope: without it the text goes in as it is, whatever it looks like.
   */
  function place({ text, images }: DraftContent, saved: CommentDraft | undefined, origin: "draft" | "stash") {
    const list: Array<ReplyComment | TypingComment> = saved?.comments ?? []
    const { texts, rest } = claimAttachments(saved?.typing ? [...list, saved.typing] : list, attachmentsOf(images), saved && commentPlaces(text, images))
    if (saved) ctx.comments.restore(texts.slice(0, list.length) as ReplyComment[], saved.parked, origin)
    state.pastes = []
    editor.replaceAll(chipped(saved ? saved.draft : text))
    state.attachments = rest
    const typing: TypingComment | undefined = texts[list.length]
    if (!typing) return
    const own = editedAttachments(typing.text, typing.attachments ?? [], typing.edit === undefined ? [] : texts[typing.edit - 1]?.attachments ?? [])
    if (ctx.comments.resume({ ...typing, attachments: own })) return
    // Its passage is gone: the words join the prompt.
    editor.insert(editor.text.trim() ? `\n\n${typing.text}` : typing.text)
    state.attachments = [...rest, ...own]
  }

  /**
   * Puts a session's saved draft back, only on an empty screen; else all of it waits in the stash. `announce` (the start) then looks
   * for the unsent drafts of the project's other sessions, for example a terminal that was closed mid-typing, and says so in a notice.
   */
  async function restoreDraft(target: SessionId, options: { announce?: boolean } = {}) {
    const draft = await drafts.restore(target)
    if (draft && target === state.sessionId) {
      const saved = parseCommentDraft(draft.text)
      const words = wordsOf(draft.text, saved)
      const missing = notRestored(words, heldBy(saved))
      // A question's open field holds the prompt: the draft goes behind it (with comments of its own, to the stash).
      const plain = !saved?.typing && !ctx.comments.composing() && !ctx.comments.store.count
      const aside = actions.setAside(plain ? () => place(draft, saved, "draft") : undefined)
      if (aside ?? nothingHere()) {
        // As it was, the cursor at the end, with no notice: it is simply the session's prompt.
        if (!aside) place(draft, saved, "draft")
        if (missing) say(missing, "warning")
        syncMentions()
        requestFrame()
      } else if (aside === false || draft.images.length || draft.text !== editor.text || ctx.comments.composing()) {
        // Written before the draft arrived: the screen stays as it is, and the next save would replace the draft.
        const files = attachmentsOf(draft.images)
        // With comments, each file keeps its place in the saved text (`place` reads it).
        if (saved) files.forEach((file, index) => { if ("ref" in file) file.ref = draft.images[index]! })
        const parked = stash.push(draft.text, files, !!saved)
        if (parked.ok) say([`Unsent draft kept in the stash (${draftSize(contentSize({ text: words, images: draft.images }))}) · ${actionHint(state.bindings, "stash.pop") ?? "/stash"} restore`, missing].filter(Boolean).join(" · "), missing ? "warning" : "info")
        else fail(parked.error)
      }
    }
    if (options.announce) await loadUnsent(true)
  }

  /** The unsent drafts of this project's other sessions (older than the retention setting are deleted first). */
  async function loadUnsent(announce = false) {
    const days = state.tuiProfile.draftRetentionDays
    const reply = await input.send({ type: "draft.list", ...(input.directory ? { directory: input.directory } : {}), excludeSessionId: state.sessionId, limit: 20, ...(days > 0 ? { maxAgeDays: days } : {}) })
    if (!reply.ok) return
    state.unsent = (reply.result?.drafts as UnsentDraft[] | undefined) ?? []
    const notice = unsentNotice(state.unsent, actionHint(state.bindings, "drafts.restore") ?? "/drafts")
    if (announce && notice) state.notice = [state.notice, notice].filter(Boolean).join(" · ")
    requestFrame()
  }

  /**
   * Brings an unsent draft of another session into the prompt. A prompt being typed is parked in the prompt stash first, and the
   * draft leaves its old session only after the prompt's own draft is saved, so a crash in between loses nothing.
   */
  async function restoreUnsent(sessionId: SessionId | undefined = state.unsent[0]?.sessionId) {
    if (!sessionId) return say("no unsent drafts")
    const reply = await input.send({ type: "draft.get", sessionId })
    const draft = reply.ok ? (reply.result?.draft as { text?: unknown; attachments?: unknown } | undefined) : undefined
    if (!draft || typeof draft.text !== "string") {
      state.unsent = state.unsent.filter((item) => item.sessionId !== sessionId)
      return say(reply.ok ? "that draft is gone" : "cannot read drafts", "warning")
    }
    const typed = editor.text
    const hadPrompt = typed.trim() !== "" || liveOnes().length > 0
    if (hadPrompt) {
      const saved = stash.push(expandedWith({ text: typed, pastes: state.pastes }), liveOnes())
      if (!saved.ok) return fail(saved.error)
    }
    // Its comments come along as chips, unless some are pending here. They are on another session's answer: no longer tied to a message.
    const free = !ctx.comments.store.count && !ctx.comments.composing()
    const saved = parseCommentDraft(draft.text)
    const untied = saved && { ...saved, comments: saved.comments.map(({ itemId: _other, ...comment }) => comment), ...(saved.typing ? { typing: { ...saved.typing, itemId: undefined } } : {}) }
    place({ text: saved && !free ? readableMessage(draft.text) : draft.text, images: Array.isArray(draft.attachments) ? draft.attachments as BlobRef[] : [] }, free ? untied : undefined, "stash")
    promptReplaced()
    await drafts.settled()
    await input.send({ type: "draft.set", sessionId, text: "" })
    state.unsent = state.unsent.filter((item) => item.sessionId !== sessionId)
    state.notice = ""
    const missing = notRestored(wordsOf(draft.text, saved), heldBy(free ? saved : undefined))
    if (missing) return say(missing, "warning")
    say(hadPrompt ? "draft restored · the prompt you had is in /stash" : "draft restored", "success", { quiet: !hadPrompt })
  }

  async function openDrafts() {
    await Promise.all([preload("drafts"), loadUnsent()])
    state.draftsState = { selected: 0 }
    state.page = "drafts"
    requestFrame()
  }

  async function draftsKey(key: string) {
    const s = state.draftsState ??= { selected: 0 }
    if (key === "\x1b") {
      if (s.deleting !== undefined) delete s.deleting
      else state.page = "chat"
    } else if (key === "\x1b[A" || key === "\x1b[B") {
      s.selected = Math.max(0, Math.min(state.unsent.length - 1, s.selected + (key.endsWith("B") ? 1 : -1)))
      delete s.deleting
    } else if (key === "\x04") {
      const target = state.unsent[s.selected]
      if (target && s.deleting === target.sessionId) {
        delete s.deleting
        await input.send({ type: "draft.set", sessionId: target.sessionId, text: "" })
        state.unsent = state.unsent.filter((item) => item.sessionId !== target.sessionId)
        s.selected = Math.max(0, Math.min(s.selected, state.unsent.length - 1))
      } else if (target) s.deleting = target.sessionId
    } else if (key === "\r" && state.unsent[s.selected]) {
      const target = state.unsent[s.selected]!.sessionId
      state.page = "chat"
      await restoreUnsent(target)
    }
    requestFrame()
  }

  /** A text file in the prompt goes inside the message; in a comment it goes as an attachment, so the comment stays short and keeps it as a draft. */
  async function addTextFile(file: PendingAttachment & { kind: "text" }, still: () => boolean) {
    if (!ctx.comments.composing()) return addAttachment(file)
    const stored = await fileAttachment({ send: input.send, file })
    if (!still()) return
    if ("error" in stored) return (ctx.comments.stayOpen(), fail(stored.error))
    addAttachment(stored, file)
  }

  /**
   * Resolves a local path: media becomes a chip, project files/directories a mention, external text a chip. `still` is the paste it is
   * part of (`comments.pasting`); on its own it is one.
   */
  async function attachPasted(rawPath: string, still?: () => boolean): Promise<boolean> {
    if (!still) return ctx.comments.pasting((mine) => attachPasted(rawPath, mine))
    if (input.remote) {
      say("path attachments disabled while remote", "warning")
      requestFrame()
      return false
    }
    const reply = await input.send({ type: "attachment.paste", path: rawPath, ...(input.directory ? { directory: input.directory } : {}) })
    if (!still()) return true
    if (!reply.ok) {
      // A line that is no file stays the text it was, quietly: pasting a path to talk about it is no error. A file the limits refuse
      // (too big, not a supported type) adds nothing, token or path, and says why.
      const notFile = /^(not a file|path must be absolute)/.test(reply.error.message.replace(/^\[[A-Z]+\]: /, ""))
      if (!notFile) (ctx.comments.stayOpen(), fail(reply.error.message))
      requestFrame()
      return !notFile
    }
    const result = reply.result as AttachmentPasteResult
    if (result.kind === "image" || result.kind === "document") addAttachment(result.kind === "image" ? { kind: "image", ref: result.attachment, name: result.name, ...(result.width && result.height ? { width: result.width, height: result.height } : {}) } : { kind: "document", ref: result.attachment, name: result.name })
    else if (result.kind === "mention") editor.insert(`@${/\s/.test(result.path) ? JSON.stringify(result.path) : result.path} `)
    else if (result.kind === "file") addAttachment({ kind: "file", name: result.name, path: result.path, size: result.size, type: result.type })
    else await addTextFile({ kind: "text", name: result.name, content: result.content, ...(result.directory ? { directory: true } : {}) }, still)
    state.notice = ""
    requestFrame()
    return true
  }

  /**
   * Explicit clipboard action. Terminal paste events never probe the image clipboard.
   */
  async function pasteClipboardImage({ text = true }: { text?: boolean } = {}) {
    if (input.remote) {
      say("clipboard images disabled while remote", "warning")
      requestFrame()
      return
    }
    await ctx.comments.pasting(async (still) => {
      const reply = await input.send({ type: "attachment.clipboard", text })
      if (!still()) return
      if (!reply.ok) {
        ctx.comments.stayOpen()
        fail(reply.error.message)
        requestFrame()
        return
      }
      if (reply.result?.kind === "text") {
        insertPasted(String(reply.result.text))
        syncDraft()
        drafts.flush()
        syncMentions()
      }
      else {
        const { width, height } = reply.result ?? {}
        addAttachment({ kind: "image", ref: reply.result?.attachment as BlobRef, name: String(reply.result?.name ?? "clipboard.png"), ...(typeof width === "number" && typeof height === "number" ? { width, height } : {}) })
      }
      state.notice = ""
      requestFrame()
    })
  }

  /** What the prompt changed to by undo, redo, a stash or the external editor: popups and the draft follow the text. */
  function promptReplaced() {
    state.suggestion = 0
    syncMentions()
    syncDraft()
    requestFrame()
  }

  function undoEdit(direction: "undo" | "redo") {
    if (editor[direction]()) return promptReplaced()
    say(direction === "undo" ? "nothing to undo" : "nothing to redo")
  }

  function stashPrompt() {
    if (editor.text.trim() === "" && !liveOnes().length) return say("nothing to stash")
    const saved = stash.push(expandedWith({ text: editor.text, pastes: state.pastes }), liveOnes())
    if (!saved.ok) return fail(saved.error)
    // Parked, not discarded: the stash holds it.
    state.submits++
    editor.clear()
    state.pastes = []
    state.attachments = []
    promptReplaced()
    say(`stashed · ${stash.size} kept · /stash pop restores it`, "success")
  }

  /** Brings back the newest stash (or the `number`th of `/stash list`); a prompt being typed is stashed in its place, never lost. */
  function restoreStash(number = 1) {
    const next = stash.list().at(-number)
    const saved = next?.draft ? parseCommentDraft(next.text) : undefined
    if (saved && (ctx.comments.store.count || ctx.comments.composing())) return say("that one has comments · send or drop the ones here first", "warning")
    const typed = editor.text
    const replacement = typed.trim() !== "" || liveOnes().length ? { text: expandedWith({ text: typed, pastes: state.pastes }), at: ctx.now(), attachments: liveOnes() } : undefined
    const { entry, result } = stash.pop(number, replacement)
    if (!result.ok) return fail(result.error)
    if (!entry) return say(stash.size ? `no stash ${number}` : "the stash is empty", "warning")
    place({ text: entry.text, images: saved ? (entry.attachments ?? []).flatMap((item) => "ref" in item ? [item.ref] : []) : [] }, saved, "stash")
    if (!saved) state.attachments = entry.attachments ?? []
    promptReplaced()
    say(typed.trim() === "" ? "restored from the stash" : "restored · the prompt you had is stashed", "success", { quiet: typed.trim() === "" })
  }

  async function listStash() {
    await preload("stash")
    state.stashState = { selected: 0 }
    state.page = "stash"
    requestFrame()
  }

  function stashKey(key: string) {
    const s = state.stashState ??= { selected: 0 }
    if (key === "\x1b") {
      if (s.deleting !== undefined) delete s.deleting
      else state.page = "chat"
    } else if (key === "\x1b[A" || key === "\x1b[B") {
      s.selected = Math.max(0, Math.min(stash.size - 1, s.selected + (key.endsWith("B") ? 1 : -1)))
      delete s.deleting
    } else if (key === "\x04") {
      if (s.deleting === s.selected) {
        const { result } = stash.pop(s.selected + 1)
        if (!result.ok) fail(result.error)
        s.selected = Math.max(0, Math.min(s.selected, stash.size - 1))
        delete s.deleting
      } else if (stash.size) s.deleting = s.selected
    } else if (key === "\r" && stash.size) {
      restoreStash(s.selected + 1)
      state.page = "chat"
    }
    requestFrame()
  }

  async function runStashCommand(args: string) {
    const [sub = "", rest = ""] = args.split(/\s+/)
    const number = /^[1-9]\d*$/.test(rest) ? Number(rest) : undefined
    if (sub === "") return listStash()
    if (sub === "list" || sub === "ls") return listStash()
    if (sub === "pop") return restoreStash(number)
    if (sub === "drop") {
      const dropped = stash.pop(number)
      if (!dropped.result.ok) return fail(dropped.result.error)
      if (!dropped.entry) return say(number === undefined ? "the stash is empty" : `no stash ${number}`, "warning")
      return say("dropped from the stash")
    }
    if (sub === "clear") {
      const cleared = stash.clear()
      return cleared.ok ? say("stash cleared") : fail(cleared.error)
    }
    state.notice = "usage: /stash [list | pop [n] | drop [n] | clear]"
  }

  /** The prompt's text through `$VISUAL`/`$EDITOR` in a temporary file; the terminal is handed over while it runs. */
  async function editInExternalEditor() {
    if (input.remote) return say("external editor disabled while remote", "warning")
    if (state.page !== "chat") return
    let launch: EditorLauncher
    try {
      launch = await (input.editorLauncher ?? loadEditorLauncher)()
    } catch {
      return fail("the external editor is not available in this install")
    }
    const result = await launch({
      text: editor.text,
      env: { VISUAL: env.VISUAL, EDITOR: env.EDITOR },
      ...(input.terminal ? { suspend: input.terminal.suspend, resume: input.terminal.resume } : {}),
    })
    requestFrame()
    if (!result.ok) return result.reason === "no-editor" ? say(result.message, "warning") : fail(result.message)
    if (!result.changed) return say("prompt unchanged")
    editor.replaceAll(result.text)
    promptReplaced()
    say("prompt updated from your editor", "success", { quiet: true })
  }

  /** Copies the `nth` most recent assistant answer (1 = the last) to the system clipboard through the terminal (OSC 52). */
  function copyAnswer(nth = 1, note?: string) {
    const answers = state.transcript.blocks().filter((block) => block.kind === "agent_message" && block.text.trim() !== "")
    const answer = answers[answers.length - nth]
    if (!answer) return say(answers.length === 0 ? "no answer to copy yet" : `only ${answers.length} answer${answers.length === 1 ? "" : "s"} so far`, "warning")
    const sequence = osc52Copy(withoutUnfinished(answer.text).trim(), { tmux: Boolean(env.TMUX) })
    if (!sequence) return fail("that answer is too long to copy through the terminal")
    input.screen.write?.(sequence)
    say(`${nth === 1 ? "copied the last answer" : `copied answer ${nth} from the end`}${note ? ` · ${note}` : ""}`, "success")
  }

  /** The daemon keeps only the head of a very long prompt in recall and ends it with this note (see `cappedPromptHistoryEntry` in the store). */
  const TRUNCATED_RECALL = /\n… \[truncated: (\d+) chars, first \d+ kept\]$/

  /** A recalled shell line goes back into shell mode (its text is the editor text of shell mode, so `!!cmd` stays `!cmd`); anything else leaves it. */
  function showRecalled(entry: RecallEntry) {
    editor.clear()
    // The message as it was composed: pastes as chips, images and files as chips (when this run composed it); else its plain text.
    state.pastes = []
    editor.insert(chipped(entry.text))
    state.attachments = composedAttachments(entry.text) ?? []
    state.recall.shown = editor.text
    state.shellMode = entry.kind === "shell"
    const truncated = TRUNCATED_RECALL.exec(entry.text)
    if (truncated) say(`truncated prompt, ${truncated[1]} chars originally`, "warning")
    else if (entry.kind === "draft") say("draft · not sent", "info")
  }

  /** The daemon's list as recall entries; an older daemon answers only `prompts`, all of them sent messages. */
  function recallEntriesOf(result: Record<string, unknown> | undefined): RecallEntry[] {
    const entries = result?.entries
    if (Array.isArray(entries)) {
      return entries.flatMap((entry): RecallEntry[] => {
        const { id, kind, text } = entry as { id?: unknown; kind?: unknown; text?: unknown }
        if (typeof text !== "string") return []
        return [{ text, kind: kind === "command" || kind === "shell" || kind === "draft" ? kind : "sent", ...(typeof id === "number" ? { id } : {}) }]
      })
    }
    return Array.isArray(result?.prompts) ? (result.prompts as string[]).map((text): RecallEntry => ({ text, kind: "sent" })) : []
  }

  /** The history is the local daemon's: a remote client keeps only what it enters itself, in memory. */
  /** The project's history, or undefined when the daemon did not answer (restarting, reconnecting): the next ↑ asks again. */
  async function loadRecall(): Promise<RecallEntry[] | undefined> {
    if (input.remote || !input.directory) return []
    const reply = await input.send({ type: "prompt.history", directory: input.directory, limit: 500 })
    return reply.ok ? recallEntriesOf(reply.result) : undefined
  }

  async function recallOlder() {
    state.recall.prompts ??= await loadRecall()
    if (!state.recall.prompts || state.recall.index + 1 >= state.recall.prompts.length) return
    if (state.recall.index === -1) {
      // Leaving the text behind for another entry: it stays reachable with ↓, and it is kept as a draft in case it is never come back to.
      state.recall.draft = editor.text
      state.recall.draftCursor = editor.cursorOffset
      state.recall.shell = state.shellMode
      state.recall.draftPastes = state.pastes
      state.recall.draftAttachments = state.attachments
      keepDiscarded({ toast: false, track: false })
    }
    state.recall.index++
    showRecalled(state.recall.prompts[state.recall.index]!)
  }

  function recallNewer() {
    state.recall.index--
    if (state.recall.index >= 0) return showRecalled(state.recall.prompts![state.recall.index]!)
    editor.clear()
    editor.insert(state.recall.draft)
    editor.moveTo(state.recall.draftCursor)
    state.pastes = state.recall.draftPastes
    state.attachments = state.recall.draftAttachments
    state.shellMode = state.recall.shell
  }

  /** Moves a text to the top of this terminal's copy of the list (a draft never demotes an entry that was really entered). */
  function bump(text: string, kind: RecallKind) {
    const list = state.recall.prompts
    if (!list) return
    const existing = list.find((entry) => entry.text === text)
    state.recall.prompts = [{ text, kind: kind === "draft" && existing ? existing.kind : kind }, ...list.filter((entry) => entry.text !== text)]
  }

  /** A prompt just entered (sent, a slash command, a shell line): the top of the list; `text` is the editor text, `!` of `!!cmd` included. */
  function remember(text: string, kind: RecallKind = "sent") {
    if (input.remote && !state.recall.prompts) state.recall.prompts = []
    bump(text, kind)
    state.recall.index = -1
    state.recall.draft = ""
    state.recall.shell = false
  }

  /** A slash command run in this terminal never reaches the daemon as a prompt: the history is told. */
  function recordCommand(text: string, sessionId: SessionId) {
    if (input.remote || !sessionId) return
    void input.send({ type: "prompt.record", sessionId, text, kind: "command" }).catch(() => undefined)
  }

  /** A command picked from the slash menu runs without being submitted: it still counts as entered. */
  function ranCommand(text: string) {
    remember(text, "command")
    recordCommand(text, state.sessionId)
  }

  /**
   * The prompt is about to be emptied or replaced without being sent: text worth keeping (12+ characters or several lines) is
   * saved as a draft entry of the project's history, reachable with ↑. `toast` says so once; `track` puts it on top of this
   * terminal's list (not when it is also the unsent text at the bottom of an ongoing recall).
   */
  function keepDiscarded(options: { toast?: boolean; track?: boolean; text?: string } = {}): Promise<void> {
    const text = expandedWith({ text: options.text ?? editor.text, pastes: state.pastes })
    if (input.remote || !state.sessionId || !worthKeeping(text)) return Promise.resolve()
    if (options.track !== false) bump(text, "draft")
    return input.send({ type: "prompt.record", sessionId: state.sessionId, text, kind: "draft" }).then((reply) => {
      if (options.toast && reply.ok && reply.result?.kept) say("draft saved · ↑ to restore", "success", { quiet: true })
    }).catch(() => undefined)
  }

  /** Custom commands plus the terminal extensions' `/name`s; the same array as `customCommands` while no extension has registered anything. */
  function suggestionPool(): SlashCommand[] {
    const commands = [...customCommands, ...(input.diagnostics ? DIAGNOSTIC_COMMANDS.filter((command) => !input.remote?.readOnly || command.name !== "snapshot") : [])]
    if (!state.ext || !extOn()) return commands
    const own = state.ext.commands().map(({ name, description, hint }): SlashCommand => ({ name, group: "more", aliases: [], summary: description, ext: true, ...(hint ? { hint } : {}) }))
    return [...commands.filter((command) => !own.some((mine) => mine.name === command.name)), ...own]
  }

  function loadCustomCommands(refresh = false) {
    if (refresh) customLoad = undefined
    customLoad ??= (async () => {
      if (!input.directory) return
      const reply = await input.send({ type: "commands.list", directory: input.directory })
      const list = reply.ok ? ((reply.result?.commands as Array<{ name: string; description: string; argumentHint: string; source?: string; workflow?: "script" | "plan" }>) ?? []) : []
      customCommands = list.filter((c) => !(c.source === "builtin" && COMMIT_TEMPLATES.has(c.name))).map((c) => ({ name: c.name, group: "more", aliases: [], summary: [c.argumentHint, c.description].filter(Boolean).join("  "), custom: true as const, ...(c.argumentHint ? { hint: c.argumentHint } : {}), ...(c.workflow ? { workflow: c.workflow } : {}), ...(c.source === "mcp" ? { mcp: true as const } : {}) }))
      requestFrame()
      if (!input.remote?.readOnly) void input.send({ type: "commands.discover", directory: input.directory }).then((discovered) => {
        if (!discovered.ok) return
        const prompts = (discovered.result?.commands as Array<{ name: string; description: string; argumentHint: string }>) ?? []
        if (!prompts.length) return
        for (const prompt of prompts) {
          const existing = customCommands.find((command) => command.name === prompt.name)
          if (existing && !existing.mcp) continue
          customCommands = customCommands.filter((command) => command.name !== prompt.name)
          customCommands.push({ name: prompt.name, group: "more", aliases: [], summary: [prompt.argumentHint, prompt.description].filter(Boolean).join("  "), custom: true, ...(prompt.argumentHint ? { hint: prompt.argumentHint } : {}), ...(existing?.mcp ? { mcp: true as const } : {}) })
        }
        if (state.page === "chat" && /^\/[a-z0-9][a-z0-9:_-]*$/i.test(editor.text)) requestFrame()
      }).catch(() => undefined)
    })()
    return customLoad
  }

  /** At most one `files.search` in flight; a keystroke while one runs replaces the pending query, not queues it (latest wins). */
  async function runMentionSearch(directory: string) {
    while (state.mentionPending !== undefined) {
      const query = state.mentionPending
      state.mentionPending = undefined
      state.mentionInFlight = true
      try {
        const [reply, catalog, sessions] = await Promise.all([
          input.send({ type: "files.search", directory, query, limit: 50 }),
          input.remote?.readOnly ? undefined : input.send({ type: "mcp.catalog", directory }),
          input.remote || !wantsThreads(query) ? undefined : input.send({ type: "session.list", directory, limit: 20, hideEmpty: true }),
        ])
        if (state.mentionToken?.query === query) {
          const files = [...threadMentions(sessions?.ok ? (sessions.result?.sessions as SessionSummary[] | undefined) : undefined, query, state.sessionId), ...(reply.ok ? (reply.result?.files as MentionEntry[]) ?? [] : [])]
          const resources = catalog?.ok ? (catalog.result?.resources as Array<{ id: string; description?: string }>) ?? [] : []
          state.mentionResults = [...agentMentions(state.agentReport?.agents, query), ...files, ...resources.filter((entry) => `${entry.id} ${entry.description ?? ""}`.toLowerCase().includes(query.toLowerCase())).map((entry): MentionEntry => ({ path: entry.id, kind: "resource", ...(entry.description ? { description: entry.description } : {}) }))].slice(0, 50)
          state.mentionSuggestion = 0
          requestFrame()
        }
      } catch {
        if (state.mentionToken?.query === query) state.mentionResults = []
      } finally {
        state.mentionInFlight = false
      }
    }
  }

  /** `:name:` shortcodes: the tier includes them (`emoji_shortcodes`, balanced and full) and the `emojiShortcodes` setting is on. */
  const shortcodesOn = () => state.tuiProfile.emojiShortcodes && featureOn(state.settingsNow, "emoji_shortcodes")

  /** Recomputes the `@` token at the cursor after an edit; fetches its matches when the query changed. */
  function syncMentions() {
    if (state.page !== "chat") return
    const lines = editor.lines()
    const slashActive = lines.length === 1 && slashSuggestions(editor.text, suggestionPool()).length > 0
    const row = lines[editor.cursor.row] ?? ""
    const token = slashActive || state.shellMode ? undefined : findMentionToken(row, editor.cursor.col)
    const slash = token || slashActive || state.shellMode ? undefined : findSlashToken(row, editor.cursor.col, editor.cursor.row === 0)
    const emoji = token || slash || slashActive || state.shellMode || !shortcodesOn() ? undefined : findEmojiToken(lines, editor.cursor.row, editor.cursor.col)
    state.mentionSuggestion = 0
    // `:fi` offers emoji names from the table, which loads here on first use and redraws the list once it is in.
    if (emoji) {
      state.mentionToken = emoji
      state.mentionLastQuery = undefined
      const loaded = loadedEmojiTable()
      // Your own emoji are listed only where the tier has them (`custom_emoji`, full): elsewhere the folder is not read.
      const mine = featureOn(state.settingsNow, "custom_emoji") ? customEmojiNames(input.dataDir) : []
      state.mentionResults = loaded ? emojiMentions(loaded, emoji.query, 50, mine) : []
      if (!loaded) void loadEmojiTable().then(() => { if (state.mentionToken === emoji) { state.mentionResults = emojiMentions(loadedEmojiTable()!, emoji.query, 50, mine); requestFrame() } }).catch(() => undefined)
      return
    }
    // A command named mid-prompt is completed from the list already loaded: no search.
    if (slash) {
      state.mentionToken = slash
      state.mentionResults = commandMentions(suggestionPool(), slash.query)
      state.mentionLastQuery = undefined
      return
    }
    state.mentionToken = token
    if (!token) {
      state.mentionResults = []
      state.mentionLastQuery = undefined
      return
    }
    if (!input.directory || token.query === state.mentionLastQuery) return
    state.mentionLastQuery = token.query
    state.mentionPending = token.query
    if (!state.mentionInFlight) void runMentionSearch(input.directory)
  }

  /**
   * A `:name:` the user just closed becomes its emoji, in place. Called after a typed `:` only (pasted text and restored drafts stay
   * as written); the table is loaded here, and only when the text before the cursor already looks like a shortcode.
   */
  async function convertShortcode() {
    if (!shortcodesOn() || state.shellMode) return
    const lines = editor.lines()
    const { row, col } = editor.cursor
    const before = graphemes(lines[row] ?? "").slice(0, col).join("")
    if (!endsInShortcode(before) || (lines.length === 1 && /^\//.test(lines[0] ?? ""))) return
    const emoji = await loadEmojiTable()
    const now = editor.cursor
    if (editor.lines()[now.row] !== lines[row] || now.row !== row || now.col !== col) return
    const found = completedShortcode(emoji, lines, row, col)
    if (found) editor.replaceCurrentLine(found.start, col, found.glyph)
  }

  /** Execution stays in the daemon; Tab only inserts the invocation. */
  async function expandCustom(text: string) {
    // `/commit push|pr` and `/pr comments` (or its alias `/pr-watch comments`) run the daemon's `commit-push`, `commit-pr` and `pr-comments` templates.
    const commit = /^\/(commit\s+(?:push|pr)|(?:pr|pr-watch)\s+comments)(?=\s|$)/i.exec(text)
    if (commit) text = `/${commit[1]!.toLowerCase().replace(/^pr-watch/, "pr").replace(/\s+/, "-")}${text.slice(commit[0].length)}`
    const match = /^\/([a-z0-9][a-z0-9:_-]*)(?:\s+([\s\S]*))?$/i.exec(text)
    if (!match || !input.directory) return undefined
    await loadCustomCommands(true)
    // `commit-push`, `commit-pr` and `pr-comments` are the daemon's templates behind `/commit push`, `/commit pr` and `/pr comments`; typed as a name of their own they are no command (unless the user wrote a command of that name).
    if (!commit && COMMIT_TEMPLATES.has(match[1]!.toLowerCase()) && !customCommands.some((c) => c.name === match[1]!.toLowerCase())) return undefined
    if (!customCommands.some((c) => c.name === match[1]!.toLowerCase()) && !commit && !["init", "review", "commit", "pr-comments", "security-review", "bughunter", "ultraplan", "wiki", "verify"].includes(match[1]!.toLowerCase()) && !match[1]!.includes(":")) return undefined
    if (customCommands.find((command) => command.name === match[1]!.toLowerCase())?.mcp) {
      const reply = await input.send({ type: "commands.expand", directory: input.directory, name: match[1]!.toLowerCase(), args: match[2] ?? "" })
      if (reply.ok) return String(reply.result?.prompt ?? "")
      state.notice = reply.error.message
      return null
    }
    const saved = customCommands.find((command) => command.name === match[1]!.toLowerCase())?.workflow
    if (saved) {
      // The prompt is cleared only if it is still this invocation in this chat when the workflow has started: a draft written or opened meanwhile is not ours to erase.
      const startedIn = state.sessionId
      const typed = editor.text
      await actions.runWorkflow({ name: match[1]!.toLowerCase(), args: (match[2] ?? "").trim(), kind: saved })
      if (state.sessionId === startedIn && editor.text === typed) {
        editor.clear()
        editor.resetHistory()
      }
      requestFrame()
      return null
    }
    return { name: match[1]!.toLowerCase(), args: match[2] ?? "" }
  }

  return { insertPasted, expandedPrompt, expandedWith, chipped, composedAttachments, rememberComposed, attachmentsOf, liveOnes, stashKey, syncDraft, restoreDraft, restoreUnsent, openDrafts, draftsKey, attachPasted, pasteClipboardImage, undoEdit, stashPrompt, restoreStash, runStashCommand, editInExternalEditor, copyAnswer, recallOlder, recallNewer, remember, recordCommand, ranCommand, keepDiscarded, bump, recallEntriesOf, suggestionPool, loadCustomCommands, syncMentions, convertShortcode, expandCustom }
}
