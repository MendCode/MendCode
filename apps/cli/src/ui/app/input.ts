import { sideInPanel } from "./file-slot"
import type { createScratch } from "./scratch"
import type { createGoal } from "./goal"
import type { createPrompt } from "./prompt"
import type { createMemory } from "./memory"
import { createKeyTokenizer, type KeyToken } from "../keys"
import { connectPaste, connectPasteAction } from "../lazy-pages"
import { runningSubagents, stopSubagents as stopSessionSubagents } from "./subagent-stop"
import { composeSubmission, liveAttachments, pastedPaths, type PendingAttachment } from "../../view/attachments"
import { livePastes } from "../../view/paste-placeholders"
import { parseSlash, slashRefusal } from "../../view/commands"
import { removedAliasHint } from "../../view/slash-aliases"
import { hoistCommand } from "../../view/mentions"
import type { AppContext } from "./context"
import type { ItemId, SessionId, TurnId } from "@mendcode/protocol"
import { DOUBLE_ESC_MS, RETRACT_MAX_STEPS, RETRACT_NARRATION_CHARS } from "./constants"
import { createIdFactory, MAX_DRAFT_CHARS } from "@mendcode/protocol/wire"
import { moveLongText, moveTextFiles } from "./paste-upload"
import { createOutbox, heldForHub, linkDown, notSent, OUTBOX_HUB_NOTICE, OUTBOX_NOTICE } from "./outbox"

/** Plain text split over several terminal reads still counts as one paste while the reads follow each other this closely. */
export const PASTE_BURST_MS = 40
/** Newlines inside one plain read that make it a paste, or a single one with this many characters of text. Typed-ahead text and scripted input rarely reach either. */
const PASTE_BURST_LINES = 2
const PASTE_BURST_CHARS = 48

/** How long a sent message waits for the daemon's copy before the chat shows it itself. */
const SENT_SHOWS_AFTER_MS = 120

export function createInput(ctx: AppContext, actions: {
  recordSlash?: (name: string) => void
  rewind: ReturnType<typeof import("./session").createSession>["rewind"]
  findPaste(text: string): boolean
  connectAction(action: import("../../view/connect-page").ConnectAction): Promise<void>
  composer: ReturnType<typeof import("./composer-recovery").createComposerRecovery>
  /** `unmark`: the message did not go after all, so the selection goes with the next one. */
  prepareIdeContext(): Promise<{ text: string; markSent(): void; unmark?(): void }>
  attachPasted: ReturnType<typeof createPrompt>["attachPasted"]
  insertPasted: ReturnType<typeof createPrompt>["insertPasted"]
  expandedPrompt: ReturnType<typeof createPrompt>["expandedPrompt"]
  rememberComposed: ReturnType<typeof createPrompt>["rememberComposed"]
  pasteClipboardImage: ReturnType<typeof createPrompt>["pasteClipboardImage"]
  syncMentions: ReturnType<typeof createPrompt>["syncMentions"]
  syncDraft: ReturnType<typeof createPrompt>["syncDraft"]
  compactionPaste(text: string): Promise<void>
  scratchPaste: ReturnType<typeof createScratch>["scratchPaste"]
  saveScratch: ReturnType<typeof createScratch>["saveScratch"]
  saveGoalEdit: ReturnType<typeof createGoal>["saveGoalEdit"]
  loadMemories: ReturnType<typeof createMemory>["loadMemories"]
  submitPlanDraft: (text: string) => Promise<void>
  answerQuestion: (text: string) => Promise<void>
  /** True while a question waits behind what the person is typing (see requests.ts). */
  questionHeld: () => boolean
  /** Ends the hold now: the question's card takes the prompt on the next frame. */
  releaseQuestionHold: () => void
  /** A `/loop` waiting for its one-line confirmation: enter starts it, `e` edits it, a mode lowers it; true when `text` was an answer to it. */
  confirmLoopDraft: (text: string) => Promise<boolean>
  questionPaste: (text: string) => boolean
  planReviewPaste: (text: string) => boolean
  gitPaste: (text: string) => boolean
  remember: ReturnType<typeof createPrompt>["remember"]
  recordCommand: ReturnType<typeof createPrompt>["recordCommand"]
  runExtensionCommand: (text: string) => Promise<boolean>
  runSlash: (text: string) => Promise<boolean>
  expandCustom: ReturnType<typeof createPrompt>["expandCustom"]
  suggestionPool: ReturnType<typeof createPrompt>["suggestionPool"]
  /** The line with a user alias replaced by its command, or undefined when it holds none. */
  expandAlias(text: string): string | undefined
  switchSession(sessionId: import("@mendcode/protocol").SessionId): Promise<void>
  endScratchEdit: ReturnType<typeof createScratch>["endScratchEdit"]
  endGoalEdit: ReturnType<typeof createGoal>["endGoalEdit"]
  /** True when the message is held for a question about a session that went cold; the prompt keeps its text. */
  idleGate(): Promise<boolean>
  /** Sets the session's permission mode; false when the daemon refused. */
  setPermission(next: import("@mendcode/protocol").PermissionMode): Promise<boolean>
  /** A terminal read that was not a focus report: the user is here. */
  noteInput(): void
}) {
  const { input, state, now, editor, fail, report, requestFrame, say } = ctx
  const { attachPasted, syncMentions, syncDraft, saveScratch, saveGoalEdit, loadMemories, submitPlanDraft, remember, recordCommand, runExtensionCommand, runSlash, expandCustom, endScratchEdit, endGoalEdit } = actions
  const tokenize = createKeyTokenizer()
  // Messages the link could not carry: shown as waiting in the queue, sent again when the connection returns (outbox.ts).
  const outbox = createOutbox({
    send: (command) => input.send(command),
    connected: () => state.connection === "connected",
    changed: (entries) => {
      // A message the chat already shows as sent says it waits under itself, not in a row of its own.
      state.optimisticQueue = [...(state.optimisticQueue ?? []).filter((entry) => !entry.offline), ...entries.filter((entry) => !entry.inChat).map((entry) => ({ sessionId: entry.sessionId, preview: entry.text, offline: true as const }))]
      requestFrame()
    },
    sent: (entry, reply) => {
      if (entry.inChat) {
        // Answered without a turn (an `@agent` handed on): no item of its own follows, so the message leaves; otherwise it stays as sent until it arrives.
        if (reply.ok && (reply.result?.handled === true || reply.result?.task)) entry.inChat.transcript.sending.drop(entry.inChat.key)
        else entry.inChat.transcript.sending.sent(entry.inChat.key, reply.ok ? reply.result?.queueId : undefined)
      } else if (state.sessionId === entry.sessionId) say("sent", "info")
      requestFrame()
    },
    refused: (entry, message) => {
      entry.inChat?.transcript.sending.failed(entry.inChat.key, notSent(message))
      fail(message)
      const here = state.sessionId === entry.sessionId
      // Back into the prompt it left when that is empty, its files and images included; otherwise one ↑ away in the prompt history.
      const empty = here && editor.isEmpty() && state.attachments.length === 0 && !ctx.comments.composing()
      const back = here && (entry.unsent?.() ?? true)
      if (empty && back) { if (entry.restore) entry.restore(); else editor.replaceAll(entry.typed ?? entry.text); requestFrame() }
      else {
        // Its comments cannot come back to a chat that is not open, or beside too many newer ones: there the whole message is kept.
        const text = (back ? undefined : entry.whole) ?? entry.typed ?? entry.text
        if (text.trim()) void input.send({ type: "prompt.record", sessionId: entry.sessionId as SessionId, text, kind: "draft" }).catch(() => undefined)
      }
    },
  })

  /**
   * A terminal without bracketed paste delivers a paste as plain text and newlines in one read, and each newline would send
   * what came before it. A read made only of plain text with several lines (or one line break and a lot of text), or a plain
   * read with a newline right after such a one, is therefore one paste. A single line, or a line and its Enter, is typing.
   */
  function pasteBurst(tokens: KeyToken[]): KeyToken[] {
    if (state.page !== "chat" || !state.tuiProfile.pasteBurst || state.palette || tokens.length === 0) return tokens
    const plain = tokens.every((token) => token.type === "key" && (token.seq === "\r" || token.seq === "\n" || token.seq === "\t" || !/[\x00-\x1f\x7f\x1b]/.test(token.seq)))
    if (!plain) return tokens
    const isNewline = (token: KeyToken) => token.type === "key" && (token.seq === "\r" || token.seq === "\n")
    const newlines = tokens.flatMap((token, at) => isNewline(token) ? [at] : [])
    const characters = tokens.reduce((sum, token) => sum + (token.type === "key" && !isNewline(token) ? token.seq.length : 0), 0)
    const interior = newlines.filter((at) => at < tokens.length - 1).length
    const command = tokens[0]?.type === "key" && tokens[0].seq.startsWith("/")
    // A bare Enter is always an Enter, and so is a slash command typed ahead of more text: a pasted newline comes with text, in volume.
    const burst = newlines.length > 0 && characters > 0 && !command && (state.pasteBurstUntil > now() || interior >= PASTE_BURST_LINES || interior > 0 && characters >= PASTE_BURST_CHARS)
    if (burst) state.pasteBurstUntil = now() + PASTE_BURST_MS
    return burst ? [{ type: "paste", text: tokens.map((token) => token.type === "key" ? token.seq : "").join("") }] : tokens
  }

  /** An `Esc`-prefixed key the app binds. With the keyboard protocol on, Option+key that composed a character is this binding when it is bound, and the character when it is not. */
  const altBound = (seq: string) => state.bindings.direct.has(seq) || state.bindings.inline.has(seq) || seq === "\x1b}" || seq === "\x1b]" || state.page === "tutorial"

  /** With the keyboard protocol on, `CSI u` keys become the sequences the keymap knows (ui/keyboard-protocol.ts) and a modifier pressed alone is dropped; otherwise the keys unchanged. */
  function realKeys(tokens: KeyToken[]): KeyToken[] {
    if (!input.screen.keyboard?.active) return tokens
    return tokens.flatMap((token): KeyToken[] => {
      if (token.type !== "key") return [token]
      const seq = input.screen.translateKey(token.seq, altBound)
      return seq ? [{ type: "key", seq }] : []
    })
  }

  /** Raw stdin chunk: split into keys and handled in order. Without `onKey` it is read and answers nothing. */
  async function onInput(data: string, onKey?: (key: string) => Promise<void>) {
    let pasted = false
    const raw = input.screen.consumeTerminalInput?.(data) ?? data
    if (raw) actions.noteInput()
    // The person is back at the keyboard: the restart into the new build has been seen.
    if (raw && state.updated) state.updated = false
    const tokens = tokenize(raw)
    if (!onKey) return
    for (const token of pasteBurst(realKeys(tokens))) {
      // Text came in: the key that undoes is the text's again.
      if (token.type === "paste") void state.chatPlace?.claim("")
      if (token.type === "key") await onKey(token.seq)
      // An extension modal gets a paste as typed text (one key per character); it never reaches the prompt behind it.
      else if (state.extModalId) await onKey(token.text.replace(/\s+/g, " "))
      else if (state.page === "env") { await onKey(token.text.replace(/\r\n?/g, "\n").replace(/\n$/, "")); continue }
      else if (actions.planReviewPaste(token.text)) continue
      else if (actions.gitPaste(token.text)) continue
      else if (state.page === "chat") {
        // The left list's search takes a paste as it takes keys (keys.ts): into its query, never the prompt behind it.
        if (state.sidebarSearch?.paste(token.text)) continue
        if (state.goTo?.paste(token.text)) continue
        if (state.chatPlace?.paste(token.text)) continue
        if (state.promptSearch && actions.composer.searchPaste(token.text)) continue
        if (state.find && !state.palette && actions.findPaste(token.text)) continue
        if (state.palette) {
          await onKey(token.text.replace(/\s+/g, " "))
          continue
        }
        const chat = state.sideChats.get(state.sessionId)
        // A question in the prompt's place takes the paste, as it takes the keys.
        const questioned = state.transcript.pendingRequests[0]?.kind === "question" && !actions.questionHeld()
        if (chat?.open && !(questioned && !sideInPanel(state, input.screen.size.width)) && (sideInPanel(state, input.screen.size.width) ? chat.focused : !state.sidebarFocus && !state.rightFocus)) {
          chat.editor.insert(token.text.replace(/\s+/g, " "))
          if (chat.draft.length > 4_000) chat.draft = chat.draft.slice(0, 4_000)
          requestFrame()
          continue
        }
        if (state.compactionLive.focused) continue
        if (state.editingScratch) { actions.scratchPaste(token.text); continue }
        if (actions.questionPaste(token.text)) continue
        // Empty paste is not consent to read the image clipboard. Only image.paste does that.
        if (token.text === "") continue
        const paths = parseSlash(token.text.trim()) ? undefined : pastedPaths(token.text)
        if (paths) {
          await ctx.comments.pasting(async (still) => {
            for (const raw of paths) {
              if (!(await attachPasted(raw, still))) editor.insert(`${raw}\n`)
              if (!still()) break
            }
          })
          syncMentions()
          requestFrame()
          continue
        }
        actions.insertPasted(token.text)
        pasted = true
        syncMentions()
        requestFrame()
      } else if (state.page === "compaction") {
        await actions.compactionPaste(token.text)
      } else if (state.page === "memory-assistant" || state.page === "export" || state.page === "skills" || state.page === "model-picker" || state.page === "history" && state.historyState.editing || state.page === "usage" && state.usageState.weatherInput !== undefined) {
        await onKey(token.text.replace(/\s+/g, " "))
      } else if (state.page === "bot-form") {
        // The form's text rows take a paste as typed text, one line (the personality's line breaks become spaces).
        const line = token.text.replace(/\s+/g, " ").replace(/[\x00-\x1f\x7f-\x9f]/g, "")
        if (line.trim()) await state.botForm?.paste(line)
      } else if (state.page === "console" && state.console?.form) {
        await onKey(token.text.replace(/[\x00-\x1f\x7f]/g, ""))
      } else if (state.page === "connect") {
        // A pasted key goes into the masked field (or is ignored); it never reaches the prompt editor.
        // While a ChatGPT sign-in waits, a pasted callback address finishes it.
        const finish = connectPasteAction(state.connectState, token.text)
        if (finish) void actions.connectAction(finish)
        else state.connectState = connectPaste(state.connectState, token.text)
        requestFrame()
      }
    }
    syncDraft()
    // A paste is hard to retype: it is saved at once instead of after the typing pause.
    if (pasted) ctx.drafts.flush()
  }

  /** The message Esc Esc is taking back: a send waits for it so the resent text does not queue behind a turn that is still stopping. */
  let retracting: Promise<void> | undefined
  /** The turn an Esc Esc is already stopping, until the daemon answered: more Esc on it wait for that answer instead of stopping it again. */
  let stoppingTurn: TurnId | undefined

  /**
   * The attachments of a prompt with each file's path made readable where the chat runs (the daemon copies it to the hub for a hub's
   * chat, leaves it for a local one). Images, PDFs and text pass through. The first refusal stops the send with its message.
   */
  async function uploadFiles(pending: readonly PendingAttachment[], sessionId: SessionId): Promise<{ attachments: PendingAttachment[] } | { error: string }> {
    const attachments: PendingAttachment[] = []
    for (const item of pending) {
      if (item.kind !== "file") { attachments.push(item); continue }
      if (input.remote) return { error: "files cannot be attached while remote" }
      const big = item.size >= 8 * 1024 * 1024
      if (big) say(`copying ${item.name}…`, "info")
      const reply = await input.send({ type: "attachment.upload", sessionId, path: item.path })
      if (!reply.ok) return { error: reply.error.message }
      attachments.push({ ...item, path: String(reply.result?.path ?? item.path) })
    }
    return { attachments }
  }

  async function submit() {
    if (retracting) await retracting
    // A user alias (`slashCommands[].aliases`) is the command it names from here on: the prompt, the history and the recents see `/changes`, not `/d`.
    const aliased = editor.text.startsWith("/") ? actions.expandAlias(editor.text.trim()) : undefined
    if (aliased) editor.replaceAll(aliased)
    // Paste labels become the text they stand for before anything reads the prompt (commands, comments, the message).
    // What was typed, labels included, is what comes back when the message cannot go.
    const typed = { text: editor.text, pastes: state.pastes, attachments: state.attachments }
    const restoreTyped = () => { editor.replaceAll(typed.text); state.pastes = typed.pastes; state.attachments = typed.attachments }
    const submissionSession = state.sessionId
    const submissionDirectory = input.directory
    // Text too long for one message goes as text attachments, pastes first, under labels (the model still reads it whole).
    // Typed text only when it is a message: a shell line, an answer or an edited note has nothing to attach to.
    const message = !(state.shellMode || state.editingScratch || state.editingGoal || state.editingMemory || state.loopDraft || state.planDraft || state.transcript.pendingRequests.length)
    // After a slash only a custom command, whose arguments carry attachments, or a line that is no command (a path) can be that long.
    const slashName = /^\/([a-z0-9][a-z0-9:_-]*)(?=\s|$)/i.exec(editor.text)?.[1]?.toLowerCase()
    const carries = slashName === undefined || actions.suggestionPool().some((command) => command.custom && command.name.toLowerCase() === slashName)
    const long = carries && (state.pastes.length || editor.text.length > MAX_DRAFT_CHARS / 2) ? await moveLongText({ send: input.send, text: editor.text, pastes: state.pastes, typed: message, labels: state.attachments.flatMap((item) => item.label ?? []) }) : undefined
    // The upload took a moment: a prompt that changed meanwhile (another session's draft, newer typing) is not this message.
    if (long && (state.sessionId !== submissionSession || input.directory !== submissionDirectory || editor.text !== typed.text)) return requestFrame()
    if (long && "error" in long) {
      fail(long.error)
      return requestFrame()
    }
    if (long) {
      if (long.text !== editor.text) editor.replaceAll(long.text)
      state.pastes = long.pastes
      state.attachments = [...state.attachments, ...long.attachments]
    }
    const pasted = state.pastes.length > 0 || long !== undefined
    if (state.pastes.length) {
      editor.replaceAll(actions.expandedPrompt())
      state.pastes = []
    }
    // A skill or custom command named after other text runs with that text as its arguments (docs/commands.md). That is for a line
    // of one's own: a pasted block or a multi-line message that mentions `/name` is a message, never that command's arguments.
    const hoisted = state.shellMode || state.editingScratch || state.editingGoal || state.editingMemory || pasted || editor.text.trim().includes("\n") ? undefined : hoistCommand(editor.text.trim(), actions.suggestionPool())
    if (hoisted) editor.replaceAll(hoisted)
    // `/plan <text>` enters plan mode and sends <text> as the message; a bare `/plan` only toggles the mode (slash.ts).
    const planned = state.shellMode || state.editingScratch || state.editingGoal || state.editingMemory || state.planDraft ? undefined : /^\/plan\s+(\S[\s\S]*)$/i.exec(editor.text.trim())
    if (planned && !slashRefusal("/plan", state.settingsNow, state.tuiProfile.slashCommands)) {
      if (state.transcript.permissionMode !== "plan" && !(await actions.setPermission("plan"))) return requestFrame()
      editor.replaceAll(planned[1]!.trim())
    }
    const text = editor.text.trim()
    // The daemon takes a message of 64 KB at most: a longer one stays in the prompt, as typed, with its size.
    if (text.length > MAX_DRAFT_CHARS) {
      restoreTyped()
      fail(`message is ${Math.ceil(text.length / 1024)} KB, the limit is 64 KB · trim it, or save it to a file and mention it with @`)
      return requestFrame()
    }
    const delivery = state.nextDelivery
    state.nextDelivery = undefined
    state.submits++
    // An error notice has no timer: the next thing sent is the action that clears it (docs/commands.md#notices).
    if (ctx.toasts.current?.variant === "error") ctx.toasts.dismiss()
    if (state.editingScratch) return saveScratch()
    if (state.editingGoal) return saveGoalEdit()
    if (state.editingMemory) {
      if (!text) return
      const reply = await input.send({ type: "memory.update", memoryId: state.editingMemory, text })
      if (!reply.ok) return (fail(reply.error.message), requestFrame())
      state.editingMemory = undefined
      editor.clear()
      state.notice = ""
      state.page = "memory"
      await loadMemories()
      return
    }
    if (state.loopDraft && await actions.confirmLoopDraft(text)) return
    if (state.planDraft) return submitPlanDraft(text)
    // A question held behind typing is not answered by what was typed for something else: Enter brings its card up (the text waits parked).
    if (state.transcript.pendingRequests[0]?.kind === "question") return actions.questionHeld() ? actions.releaseQuestionHold() : actions.answerQuestion(text)
    if (state.shellMode) {
      // `!!command`: the shell mode's own `!` came first, so a second one marks a command whose output stays out of the model's history.
      const local = text.startsWith("!")
      const command = local ? text.slice(1).trim() : text
      if (!command) return
      // The daemon runs it (no model call); an engine without shell mode answers invalid_command, shown as a notice.
      const reply = await input.send({ type: "user.shell", sessionId: state.sessionId, command, ...(local ? { local: true } : {}) })
      if (!reply.ok) {
        state.notice = reply.error.message.replace(/^\[[A-Z]+\]: /, "")
        return requestFrame()
      }
      remember(text, "shell")
      editor.clear()
      editor.resetHistory()
      state.shellMode = false
      state.notice = ""
      return requestFrame()
    }
    // Pending comments on the answer are a message of their own: Enter sends them with whatever is typed (docs/editor.md).
    if (!text && liveAttachments(state.attachments, editor.text).length === 0 && !ctx.comments.hasActive()) return
    // A command the tier does not list answers with the tier that has it; nothing runs and the line is not kept (docs/tiers.md, "Slash commands").
    const refusal = text.startsWith("/") ? slashRefusal(text, state.settingsNow, state.tuiProfile.slashCommands) : undefined
    if (refusal) {
      editor.clear()
      editor.resetHistory()
      say(refusal, "info")
      return requestFrame()
    }
    // `/connect <name>` is never kept in the prompt history: what follows the command could be a key pasted by mistake.
    const keepable = Boolean(text) && !/^\/(?:env|privacy|connect)(?:\s|$)/i.test(text)
    const command = keepable && /^\/[a-z0-9]/i.test(text)
    if (keepable) remember(text, command ? "command" : "sent")
    // A command the terminal runs itself never reaches the daemon as a message, so the project's history is told first
    // (a line that turns out to be a message is recorded again by the daemon as the same text).
    if (command) recordCommand(text, submissionSession)
    if (text.startsWith("/") && ((await runExtensionCommand(text)) || (await runSlash(text)))) return
    // A custom command expands to its prompt; any other text (including paths like /Users/…) is sent as typed.
    const expanded = text.startsWith("/") ? await expandCustom(text) : undefined
    if (expanded === null) return
    // A name that was an alias of a built-in once and is not any more is no message to the model: the line says where the command went (docs/commands.md, "Aliases").
    const moved = expanded === undefined ? removedAliasHint(text) : undefined
    if (moved) {
      editor.clear()
      editor.resetHistory()
      say(moved, "info")
      return requestFrame()
    }
    if (await actions.idleGate()) return
    // The comments and the typed text become one message; one that cannot be sent (too long) stays in the prompt, comments included.
    const attached = !state.transcript.pendingRequests.length && !(expanded !== undefined && typeof expanded !== "string") ? ctx.comments.attach(typeof expanded === "string" ? expanded : text) : undefined
    if (attached && "error" in attached) return (fail(attached.error), requestFrame())
    const ide =state.transcript.pendingRequests.length ? { text: "", markSent() {}, unmark() {} } : await actions.prepareIdeContext()
    if (state.sessionId !== submissionSession || input.directory !== submissionDirectory || editor.text.trim() !== text) return
    // What still belongs to the prompt: a deleted token took its attachment with it.
    const live = liveAttachments(state.attachments, editor.text)
    // What was attached when the message was sent; what is attached to the next one while this one uploads stays.
    const attachedNow = state.attachments
    editor.clear()
    // A sent prompt is not an edit to undo: the next one starts with a clean history.
    editor.resetHistory()
    requestFrame()
    // While the agent is asking, the prompt answers it instead of queueing a new message.
    const question = state.transcript.pendingRequests.find((request) => request.kind === "question")
    if (question) {
      const answered = await input.send({ type: "request.resolve", sessionId: state.sessionId, requestId: question.requestId, decision: { kind: "answer", text } })
      report(answered)
      return requestFrame()
    }
    // Text typed while an approval waits is a "no, do this instead" (plan feedback, a better command…).
    const approval = state.transcript.pendingRequests.find((request) => request.kind === "approval")
    if (approval && text) {
      const denied = await input.send({ type: "request.resolve", sessionId: state.sessionId, requestId: approval.requestId, decision: { kind: "deny", reason: text } })
      report(denied)
      return requestFrame()
    }
    // From here the message owns its attachments: a prompt written while it uploads must not find them in the list.
    state.attachments = state.attachments.filter((attachment) => !attachedNow.includes(attachment))
    // A message that cannot go: back into the prompt when it is empty, else kept in the history with its attachments (↑ brings it back whole).
    const keepFailed = () => {
      if (state.sessionId === submissionSession && editor.isEmpty()) { state.attachments = [...live, ...state.attachments]; if (typed.pastes.length || long) restoreTyped(); else editor.replaceAll(text); return }
      if (keepable) void input.send({ type: "prompt.record", sessionId: submissionSession, text, kind: "draft" }).catch(() => undefined)
      actions.rememberComposed({ texts: [text], pastes: livePastes(typed.pastes, typed.text), attachments: live })
    }
    // A blank chat opened from a bot takes the bot as its agent now, with its first message: only then does it become a listed chat.
    const botChat = state.pendingBot?.sessionId === state.sessionId ? state.pendingBot : undefined
    if (botChat) {
      const set = await input.send({ type: "session.agent.set", sessionId: botChat.sessionId, agent: botChat.name })
      if (!set.ok) {
        fail(set.error.message)
        keepFailed()
        return requestFrame()
      }
      if (state.pendingBot === botChat) state.pendingBot = undefined
    }
    // A file attached as a path is made readable where this chat runs: a chat the hub owns gets it copied there first.
    const sending = [...(attached?.attachments ?? []), ...live]
    const uploaded = await uploadFiles(sending, submissionSession)
    if ("error" in uploaded) {
      fail(uploaded.error)
      keepFailed()
      return requestFrame()
    }
    // A text file whose content does not fit in the message goes as an attachment too: a file never counts as typed text.
    const body = attached ? attached.message : typeof expanded === "string" ? expanded : text
    const files = await moveTextFiles({ send: input.send, length: body.length + ide.text.length, attachments: uploaded.attachments })
    if ("error" in files) {
      fail(files.error)
      keepFailed()
      return requestFrame()
    }
    // The bot assignment above is awaited: another chat may be open by now, and the message stays bound to the one it was written in.
    const stillHere = state.sessionId === submissionSession
    if (stillHere) state.attachments = state.attachments.filter((attachment) => !attachedNow.includes(attachment))
    const executable = expanded !== undefined && typeof expanded !== "string" ? expanded : undefined
    const composed = composeSubmission(attached ? attached.message : typeof expanded === "string" ? expanded : executable ? "" : text, files.attachments, executable ? "" : ide.text, attached?.within)
    // A command's arguments keep the label of a long text, so its attachment names it: the model reads it there.
    if (executable) {
      const labels = files.attachments.flatMap((item) => item.kind === "image" || item.kind === "document" ? [item.label] : [])
      composed.attachments = composed.attachments.map((ref, index) => ref.mime === "text/plain" && labels[index] ? { ...ref, label: labels[index] } : ref)
    }
    const contextText = composed.text
    composed.text = ide.text + composed.text
    // What the message was made of (its pastes, its images and files) is kept for this run, so it comes back into the prompt as it was composed.
    if (!executable) actions.rememberComposed({ texts: [text, composed.text], pastes: livePastes(typed.pastes, typed.text), attachments: sending })
    state.clearPending = stillHere && state.tuiProfile.submitScroll === "clear"
    const shownText = typeof expanded === "string" || ide.text ? text : composed.text
    const clientRequestId = crypto.randomUUID()
    // Sent while a turn runs, it is queued: the row shows now, and the daemon's own queue (or the reply) takes its place.
    const optimistic = !executable && stillHere && state.transcript.foreground !== "idle" ? { sessionId: submissionSession as string, preview: shownText.slice(0, 200), delivery } : undefined
    if (optimistic) { (state.optimisticQueue ??= []).push(optimistic); requestFrame() }
    // Sent to an idle chat another machine runs, it shows in the chat as sent now, as in a chat this machine runs: that machine's copy of
    // the message takes its place when it arrives, and meanwhile nothing calls it queued.
    const hubChat = state.sessions.some((session) => session.sessionId === submissionSession && session.hub !== undefined)
    const messageId = !executable && stillHere && !optimistic ? createIdFactory()("item") : undefined
    const inChat = messageId && hubChat ? { transcript: state.transcript, key: messageId } : undefined
    if (inChat) { inChat.transcript.sending.add({ key: inChat.key, text: shownText, at: now() }); requestFrame() }
    // Sent to an idle chat of this machine, the daemon's own copy comes in milliseconds. When it is busy and does not, the message shows as sent meanwhile.
    const late = messageId && !hubChat ? { transcript: state.transcript, key: messageId } : undefined
    const lateTimer = late ? setTimeout(() => { late.transcript.sending.add({ key: late.key, text: shownText, at: now() }); requestFrame() }, SENT_SHOWS_AFTER_MS) : undefined
    // The comments keep their own files and are still pending: only the prompt's go back to it.
    const putBack = () => { state.attachments = live; if (typed.pastes.length || long) restoreTyped(); else editor.replaceAll(text) }
    /** What went with the message does not go with the next one. Another chat opened meanwhile has its own comments: those are not touched. */
    const spend = () => { if (attached && state.sessionId === submissionSession) ctx.comments.sent(attached.comments); ide.markSent() }
    let reply: Awaited<ReturnType<typeof input.send>>
    let sentCommand: Parameters<typeof input.send>[0] | undefined
    try {
      reply = await input.send(sentCommand = executable ? { type: "commands.execute", sessionId: submissionSession, ...executable, attachments: composed.attachments, ...(composed.text ? { contextText: `\n\n${composed.text}` } : {}) } : { type: "user.submit", sessionId: submissionSession, text: composed.text, attachments: composed.attachments, clientRequestId, ...(messageId ? { messageId } : {}), ...(typeof expanded === "string" || ide.text ? { displayText: typeof expanded === "string" ? text : contextText } : {}), ...(delivery && !executable ? { delivery } : {}) })
    } finally {
      if (optimistic) state.optimisticQueue = state.optimisticQueue?.filter((entry) => entry !== optimistic)
      clearTimeout(lateTimer)
    }
    // Not sent, or answered without a turn: it leaves the chat (the prompt, the outbox or the notice has it). Taken: its own item replaces it.
    if (late && reply.ok && reply.result?.handled !== true && !reply.result?.task) late.transcript.sending.sent(late.key, reply.result?.queueId)
    else late?.transcript.sending.drop(late.key)
    // The link was down (no reply, a closed connection): the daemon may or may not have the message. It is kept once, with its
    // request id, and sent again when the connection is back; the daemon answers a repeated id with the first answer.
    // The daemon holds it because the machine that runs the chat is out of reach: it stays a waiting row, asked about until it went
    // out (the row goes and the chat shows it) or was given up (it comes back to the prompt with the reason).
    const forHub = sentCommand?.type === "user.submit" && heldForHub(reply)
    if (sentCommand?.type === "user.submit" && (forHub || !reply.ok && linkDown(reply.error.message))) {
      state.clearPending = false
      // It is on its way: the next message must not carry the same comments or selection. Refused later, they come back with it.
      spend()
      outbox.hold({
        sessionId: submissionSession, command: sentCommand, text: shownText.slice(0, 200), typed: text, ...(attached ? { whole: attached.message } : {}), ...(inChat ? { inChat } : {}),
        restore: putBack,
        unsent: () => { ide.unmark?.(); return attached && stillHere ? ctx.comments.unsent(attached.comments) : true },
      }, forHub)
      if (inChat) inChat.transcript.sending.waiting(inChat.key, forHub ? OUTBOX_HUB_NOTICE : OUTBOX_NOTICE)
      else say(forHub ? OUTBOX_HUB_NOTICE : OUTBOX_NOTICE, "info")
      return requestFrame()
    }
    // Refused (the hub said no, or could not be reached): the message shown as sent says it was not, and why.
    if (inChat && !reply.ok) inChat.transcript.sending.failed(inChat.key, notSent(reply.error.message))
    // Answered without a turn (an `@agent` handed on, a hook that stopped it): no item of its own follows, so the message leaves.
    if (inChat && reply.ok) { if (reply.result?.handled === true || reply.result?.task) inChat.transcript.sending.drop(inChat.key); else inChat.transcript.sending.sent(inChat.key, reply.result?.queueId) }
    // A message that could not go comes back to the prompt it left, unless something newer is there now (another session,
    // text typed while it was sent): that stays, and the message is one ↑ away in the prompt history.
    const restorable = state.sessionId === submissionSession && editor.isEmpty() && state.attachments.length === 0
    if (!reply.ok) state.clearPending = false
    if (!reply.ok && restorable) putBack()
    if (reply.ok) {
      // The left list orders sessions by the last message a person typed: this one moves up now, without waiting for the next list.
      const typedAt = now()
      state.sessions = state.sessions.map((session) => session.sessionId === submissionSession ? { ...session, lastHumanAt: typedAt } : session)
      // Sent from a sub-agent's thread: it goes to the session, and while queued it is that thread's to see and edit.
      const queueId = reply.result?.queueId
      if (state.agentView && state.sessionId === submissionSession && typeof queueId === "string") state.agentViews?.get(state.agentView)?.queued.set(queueId, false)
      spend()
      if (expanded !== undefined && !parseSlash(text)) actions.recordSlash?.(/^\/([a-z0-9][a-z0-9:_-]*)/i.exec(text)?.[1]?.toLowerCase() ?? "")
    }
    if (reply.ok && delivery === "steer") say(reply.result?.steered ? "steering: joins after the next tool result" : "queued: this turn cannot take it sooner", "info")
    report(reply)
    // A prompt the daemon handled without a turn says what became of it (`@agent` sent to its child, a hook that blocked it).
    if (reply.ok && reply.result?.handled === true && typeof reply.result.notice === "string") say(reply.result.notice, "info")
    if (reply.ok && reply.result?.task) await actions.switchSession((reply.result.task as import("@mendcode/protocol").TaskRecord).taskId)
    requestFrame()
  }

  /** The user message of a running turn the model has not answered yet, when Esc may take it back (`escRetract`, an empty prompt). */
  function retractable(turnId: TurnId): { itemId: ItemId; answered: boolean } | undefined {
    if (!state.tuiProfile.escRetract || state.shellMode || input.remote?.readOnly) return undefined
    const blocks = state.transcript.blocks().filter((block) => block.turnId === turnId)
    const message = blocks.find((block) => block.kind === "user_message")
    if (!message || message.notice || message.shell) return undefined
    // A line of narration ("Checking the routes first.") is not an answer yet: GPT models write one before every first tool call.
    const said = blocks.reduce((total, block) => total + (block.kind === "agent_message" ? block.text.trim().length : 0), 0)
    // A turn that already did real work (more than a few tool calls, thoughts or answers) is not a typo to take back: Esc Esc only stops it.
    const steps = blocks.filter((block) => block.kind === "tool_call" || block.kind === "reasoning" || block.kind === "agent_message").length
    return { itemId: message.itemId, answered: said > RETRACT_NARRATION_CHARS || steps > RETRACT_MAX_STEPS }
  }

  /**
   * Takes the unanswered message back at once: it goes in front of whatever the prompt holds and of the messages queued behind it
   * (they were written after it, so the order stays), and the daemon is told afterwards. Text and images come from what this client
   * saw being sent; when it did not see it (attached mid-turn), the daemon's report fills the prompt as before.
   */
  async function retract(itemId: ItemId) {
    const session = state.sessionId
    const sent = state.turnState.sentPrompt
    const behind = state.transcript.queue.map((entry) => ({ queueId: entry.queueId, prompt: state.turnState.queuedPrompt(entry.queueId) })).filter((entry): entry is { queueId: typeof entry.queueId; prompt: NonNullable<typeof entry.prompt> } => entry.prompt?.kind === "message")
    if (!sent || sent.kind !== "message") {
      await actions.rewind("undo", false, itemId)
      if (state.rewindCard?.state === "done") state.rewindCard = undefined
      state.notice = "message back in the prompt"
      return requestFrame()
    }
    const before = { text: editor.text, attachments: state.attachments }
    actions.composer.place([sent, ...behind.map((entry) => entry.prompt)])
    const placed = editor.text
    state.notice = "message back in the prompt"
    requestFrame()
    await actions.rewind("undo", false, itemId, sent.text, sent.attachments, true)
    if (state.sessionId !== session) return
    if (state.rewindCard?.state === "done") {
      state.rewindCard = undefined
      // The queued messages now live in the prompt: they leave the queue only once the undo went through, so a failed one loses nothing.
      const removed = await Promise.all(behind.map((entry) => input.send({ type: "queue.remove", sessionId: session, queueId: entry.queueId })))
      if (removed.some((reply) => !reply.ok)) say("a queued message had already started · it is also in the prompt", "warning")
    } else if (editor.text === placed) {
      // The undo did not happen (files changed since, an error): the prompt is as it was, and the card or error says why.
      editor.replaceAll(before.text)
      state.attachments = before.attachments
      state.notice = ""
    }
    requestFrame()
  }

  const subagentsRunning = async () => (await runningSubagents({ send: input.send, sessionId: state.sessionId })) > 0
  const stopSubagents = () => stopSessionSubagents({ send: input.send, sessionId: state.sessionId })

  async function onEscape() {
    if (state.editingScratch) return endScratchEdit()
    if (state.editingGoal) return endGoalEdit()
    if (state.editingMemory) {
      state.editingMemory = undefined
      editor.clear()
      state.notice = ""
      state.page = "memory"
      return requestFrame()
    }
    if (state.planDraft) {
      state.planDraft = undefined
      editor.clear()
      state.notice = ""
      return requestFrame()
    }
    // Esc dismisses a pending question (the card's "esc dismiss"); the agent is told it was declined.
    const question = state.transcript.pendingRequests.find((request) => request.kind === "question")
    if (question && !actions.questionHeld()) {
      editor.clear()
      const reply = await input.send({ type: "request.resolve", sessionId: state.sessionId, requestId: question.requestId, decision: { kind: "deny" } })
      report(reply)
      return requestFrame()
    }
    // The Esc after an interrupt that spared the sub-agents stops them too.
    if (state.agentStopArmedAt > 0 && now() - state.agentStopArmedAt <= DOUBLE_ESC_MS) {
      state.agentStopArmedAt = 0
      state.escArmedAt = 0
      const stopping = state.sessionId
      const { stopped, failed } = await stopSubagents()
      // A switch while the stop was on its way: its result belongs to the session left behind, not this one.
      if (state.sessionId !== stopping) return
      // An agent that would not stop leaves the arm up, so the next Esc tries it again.
      if (failed) state.agentStopArmedAt = now()
      const summary = stopped ? `stopped ${stopped} sub-agent${stopped === 1 ? "" : "s"}` : "no sub-agents running"
      state.notice = failed ? `${stopped ? `${summary} · ` : ""}${failed} could not be stopped · esc to try again` : summary
      return requestFrame()
    }
    state.agentStopArmedAt = 0
    const turnId = state.transcript.activeTurn
    if (!turnId) {
      // Idle with an empty prompt: Esc twice goes back to an earlier prompt to edit and resend.
      if (actions.composer.backtrackEscape()) requestFrame()
      return
    }
    if (stoppingTurn === turnId) {
      state.notice = "stopping · waiting for the daemon to answer"
      return requestFrame()
    }
    // The first Esc arms the cancel; the working row shows `[esc again to interrupt]` until the window closes.
    if (now() - state.escArmedAt > DOUBLE_ESC_MS) {
      state.escArmedAt = now()
      return requestFrame()
    }
    state.escArmedAt = 0
    stoppingTurn = turnId
    state.notice = "stopping…"
    requestFrame()
    try {
      await stopTurn(turnId)
    } finally {
      if (stoppingTurn === turnId) stoppingTurn = undefined
      if (state.notice.startsWith("stopping")) {
        state.notice = ""
        requestFrame()
      }
    }
  }

  async function stopTurn(turnId: TurnId) {
    // Nothing answered yet (a typo caught in time): the message is taken back, as if never sent, and waits in the prompt to fix.
    // Not while sub-agents run: the undo cancels them with the turn, and the interrupt below spares them until a third Esc.
    const unanswered = retractable(turnId)
    const interrupting = state.sessionId
    const agentsRunning = unanswered && !unanswered.answered ? await subagentsRunning() : undefined
    // A switch or a new turn while the sub-agents were looked up: this Esc no longer has a turn to act on.
    if (state.sessionId !== interrupting || state.transcript.activeTurn !== turnId) return requestFrame()
    if (unanswered && !unanswered.answered && !agentsRunning) {
      const taking = retract(unanswered.itemId).finally(() => { if (retracting === taking) retracting = undefined })
      retracting = taking
      return taking
    }
    // Only the turn stops; its sub-agents run on until a third Esc. A daemon older than this terminal refuses the field: it stops both.
    state.agentStopArmedAt = now()
    let reply = await input.send({ type: "turn.cancel", sessionId: state.sessionId, turnId, spareAgents: true })
    let spared = reply.ok
    if (!reply.ok && reply.error.code === "invalid_command") {
      state.agentStopArmedAt = 0
      reply = await input.send({ type: "turn.cancel", sessionId: state.sessionId, turnId })
      spared = false
    }
    if (spared && await subagentsRunning()) state.notice = "interrupted · sub-agents keep running · esc stops them"
    else state.agentStopArmedAt = 0
    if (reply.ok && unanswered?.answered) state.notice = "already answered · esc esc to edit"
    if (!reply.ok && reply.error.code !== "target_mismatch") fail(reply.error.message)
    // The interrupt holds the queue; the terminal sends it on, so what was queued runs once the cancelled turn has stopped.
    // With `queueRestore` the queued messages come back into the prompt instead.
    if (reply.ok && state.tuiProfile.queueRestore) await actions.composer.restoreQueue()
    else if (reply.ok && await actions.composer.sendQueueNext()) state.notice = "interrupted · sending the queued message"
    requestFrame()
  }

  return { onInput, submit, onEscape, reconnected: outbox.reconnected }
}
