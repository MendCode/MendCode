import type { Command } from "@mendcode/protocol"
import { HUB_ASK_COMMANDS, HUB_COMMANDS, HUB_NOW_COMMANDS } from "./hub-commands"

export const SYNC_TOKEN_REFUSAL = "[SYNC]: a sync token only syncs sessions; to run turns on this machine from a device, make the token with `remote token create --sync --run`"

/** Terminals: they work only where the host turned PTY on (`server.pty`), and a run token only inside the folders the daemon already works in. */
const PTY_COMMANDS = ["pty.shells", "pty.list", "pty.create", "pty.get", "pty.update", "pty.remove", "pty.connect-token"] as const
/** What a run token reads of the workflows a hub chat started (docs/sync.md, "Workflows and sub-agents of a hub chat"). */
const WORKFLOW_READS = ["workflow.list", "workflow.get", "workflow.events", "workflow.artifacts", "workflow.receipt", "workflow.export"] as const

/**
 * What a `scope: "sync-run"` token may send besides `hello` and `sync.peer` (docs/sync.md, "Running on the hub"): start a chat in a
 * folder this daemon already works in, send a prompt (with its attachments) to one of its root sessions, cancel the turn, answer its approvals, act on its queue
 * (list, send now, steer, drop, edit, move), read the attachments the chat already holds (`attachment.read`, by hash and session), with the images, PDFs and pasted text it carries (uploaded first), move one of its root sessions to another folder inside the ones it works in (`session.cd`) and
 * list the subfolders of such a folder (`session.dirs`, names only, also with no chat, from the hub's default folder), and change the model of one of its root chats
 * (`session.model.set`; a new chat may also start on a model, which the hub checks against its own list), and the chat's own state (mode, grants, goal, undo and fork, tools, context, the model roles: `hub-commands.ts` lists them). The device sees the result through the mirror. With the host's `server.pty` on, also its terminals (`pty.*`). Nothing else: no
 * files, other settings, sub-agents or memory. It also reads the workflows a root chat started and pauses, resumes, stops or
 * retries them and answers their human tasks (`WORKFLOW_DEVICE_ACTIONS`); the daemon filters `workflow.list` and `workflow.changed` to those runs.
 * It lists a root chat's tasks and children (`task.list`, `session.children`) and cancels one of its tasks (`task.status` with `cancel` only); the sync ops
 * `history` and `tail` also give a run token the sub-agents and workflow tasks below a root chat no device holds (`hub.ts`, `readable`).
 */
/**
 * What a run token reads of a hub chat's own folder and background work: the chat's changes and diff, git status, file search and viewer, its background
 * tasks (and stopping them) and its context report. The command names the chat, and its folder must be that chat's (exactly); the hub's own handler then
 * applies the checks a local client gets (paths inside the folder, symlinks resolved, secrets masked).
 */
export const FOLDER_READS = ["changes.query", "changes.file", "git.status", "files.search", "file.view", "background.list", "background.stop", "context.query"] as const
const RUN_COMMANDS: ReadonlySet<string> = new Set([...HUB_COMMANDS, ...HUB_NOW_COMMANDS, ...HUB_ASK_COMMANDS, "settings.set", "session.create", "user.submit", "turn.cancel", "request.resolve", "queue.list", "queue.promote", "queue.steer", "queue.remove", "queue.edit", "queue.reorder", "session.cd", "session.dirs", "session.model.set", "models.list", "attachment.read", ...PTY_COMMANDS, ...WORKFLOW_READS, "workflow.control", "task.list", "task.status", "session.children", "session.control", ...FOLDER_READS])

/** What it may do to them: the run's own controls and a human task's answer; never verify, accept, delete, permissions or script changes. */
export const WORKFLOW_DEVICE_ACTIONS: ReadonlySet<string> = new Set(["pause", "resume", "stop", "retry", "approve", "reject"])

export type SyncRunFacts = {
  command: Command
  sessionDirectory(sessionId: string): string | undefined
  isRoot(sessionId: string): boolean
  knownFolder(directory: string): boolean
  /** Whether the hub already holds this blob whole (a device uploads a prompt's attachments first). */
  blobStored(sha256: string, bytes: number): boolean
  /** The chat that started the workflow run (undefined: unknown run, or one started by hand). */
  workflowOrigin(workflowId: string): string | undefined
  /** Whether a device holds the chat's lease (it is then that device's, not the hub's). */
  held(sessionId: string): boolean
  /** The chat a child task belongs to. */
  taskParent(taskId: string): string | undefined
  /** The root chat above a session (itself for a root), or undefined when the session is unknown. */
  rootOf(sessionId: string): string | undefined
  /** The chat a fork was made from: where a merge goes when it names no other. */
  forkedFrom(sessionId: string): string | undefined
}

/** Whether a chat is one a device may follow on the hub: a root chat, not held by a device. */
export const deviceMayFollow = (input: Pick<SyncRunFacts, "isRoot" | "held" | "sessionDirectory">, sessionId: string | undefined) => sessionId !== undefined && input.sessionDirectory(sessionId) !== undefined && input.isRoot(sessionId) && !input.held(sessionId)

export function syncRunRefusal(input: SyncRunFacts): string | undefined {
  const { command } = input
  if (!RUN_COMMANDS.has(command.type)) return SYNC_TOKEN_REFUSAL
  if (command.type.startsWith("workflow.")) {
    if (command.type === "workflow.list") return undefined
    const workflowId = (command as { workflowId: string }).workflowId
    if (!deviceMayFollow(input, input.workflowOrigin(workflowId))) return "[SYNC]: no such workflow of a chat on this machine"
    const action = (command as { action?: string }).action
    if (command.type === "workflow.control" && action !== undefined && !WORKFLOW_DEVICE_ACTIONS.has(action)) return `[SYNC]: a device may pause, resume, stop or retry a workflow and answer its tasks; ${action} is done on this machine`
    return undefined
  }
  if ((FOLDER_READS as readonly string[]).includes(command.type)) {
    const { sessionId, directory } = command as { sessionId?: string; directory?: string }
    if (!deviceMayFollow(input, sessionId)) return "[SYNC]: no such chat on this machine"
    const trim = (value: string) => value.replace(/\/+$/, "")
    if (directory !== undefined && trim(directory) !== trim(input.sessionDirectory(sessionId!) ?? "")) return "[SYNC]: a device reads the folder of the chat it names, not another"
    return undefined
  }
  if (command.type === "task.list" || command.type === "task.status" || command.type === "session.children") {
    if (command.type === "task.list" && command.sessionId === undefined) return "[SYNC]: a device lists the tasks of one chat"
    if (command.type === "task.status") {
      if (command.action !== "cancel") return "[SYNC]: a device may cancel a task of a chat on this machine, not wait on it or detach it"
      if (input.taskParent(command.taskId) !== command.sessionId) return "[SYNC]: no such task in that chat"
    }
    if (!deviceMayFollow(input, command.sessionId)) return "[SYNC]: no such chat on this machine"
    return undefined
  }
  if (command.type === "session.create") {
    if (command.parentId || command.agent || command.title) return "[SYNC]: a chat started from a device has no parent, agent or title of its own"
    return command.directory && input.knownFolder(command.directory) ? undefined : "[SYNC]: that folder is not a project of this machine"
  }
  // An approval inside a sub-agent or workflow task is answered like the root chat's own, with the same limits (no saved rules or memories, checked below).
  if (command.type === "request.resolve" && !deviceMayFollow(input, command.sessionId) && !deviceMayFollow(input, input.rootOf(command.sessionId))) return "[SYNC]: no such chat on this machine"
  // A workflow task or a nested sub-agent of such a chat is cancelled by its own session: none of them is a task of the root's registry.
  if (command.type === "turn.cancel" && !input.isRoot(command.sessionId)) return deviceMayFollow(input, input.rootOf(command.sessionId)) ? undefined : "[SYNC]: no such chat on this machine"
  if (command.type === "session.control" && !["pause", "resume", "stop"].includes(command.action)) return "[SYNC]: a device may pause, resume or stop a chat on this machine"
  // A device picks the model of a chat on the hub, never the hub's defaults.
  if (command.type === "session.model.set" && (!command.sessionId || !command.choice)) return "[SYNC]: a device sets the model of one chat on this machine, not the defaults"
  // The model list a device reads is a chat's: the hub's own defaults and catalog without a chat are not its to read.
  if (command.type === "models.list" && !command.sessionId) return "[SYNC]: a device reads the models of one chat on this machine, not the defaults"
  if ("sessionId" in command && command.sessionId !== undefined && command.type !== "request.resolve") {
    if (!input.sessionDirectory(command.sessionId) || !input.isRoot(command.sessionId)) return "[SYNC]: no such chat on this machine"
  }
  // The model roles of a hub chat (the permission reviewer among them) are changed from its page; nothing else of the hub's settings is a device's.
  if (command.type === "settings.set") {
    if (!command.sessionId) return "[SYNC]: a device changes the model roles of one chat on this machine, not its settings"
    const keys = Object.keys(command.patch)
    if (keys.length !== 1 || keys[0] !== "models") return "[SYNC]: a device changes only the model roles of a chat on this machine; the rest of the settings are changed here"
  }
  // The mode of a chat is set directly; the launch card is how a session's own shell asks for a higher one on this machine.
  if (command.type === "session.permission.set" && command.launch) return "[SYNC]: a device sets the mode of a chat on this machine directly; a prompt-bound launch is for sessions run here"
  if (command.type === "session.run.configure" && (command.addDirs != null || command.systemPrompt != null || command.appendSystemPrompt != null)) return "[SYNC]: a device may change a chat's steps, tools, offline and context-file switches; extra folders and system prompts are set on this machine"
  // A window kept "always" is written to the machine's settings, not to the chat.
  if (command.type === "session.context-window" && command.always) return "[SYNC]: a device sets the context window of one chat on this machine; making it the default for every chat is done on this machine"
  // A merge joins two chats of this machine: both must be ones a device may follow.
  if (command.type === "session.merge") {
    const into = command.intoSessionId ?? input.forkedFrom(command.sessionId)
    if (!deviceMayFollow(input, command.sessionId) || into !== undefined && !deviceMayFollow(input, into)) return "[SYNC]: no such chat on this machine"
  }
  if (command.type === "session.compact" && command.model) return "[SYNC]: a compaction from a device runs on the model of the chat on this machine and cannot pick another"
  if (command.type === "user.submit" && command.selection?.agent) return "[SYNC]: a prompt from a device cannot pick an agent"
  if (command.type === "user.submit" && command.selection?.model) return "[SYNC]: a prompt from a device runs on the model of the chat on this machine and cannot pick another"
  // Images, PDFs and pasted text come with the prompt: the device uploaded them first, so they must be here whole.
  if (command.type === "user.submit" && command.attachments.some((ref) => !input.blobStored(ref.sha256, ref.bytes))) return "[SYNC]: an attachment of this prompt was not uploaded first"
  if (command.type === "request.resolve" && command.decision.kind === "approve" && (command.decision.remember || command.decision.memoryText || command.decision.memoryAlways)) return "[SYNC]: an approval from a device cannot save rules or memories"
  return undefined
}

/** Whether a hub's refusal of `/cd` or its folder list means the hub is an older build that does not know them (it takes them for commands a sync token may not send, or answers a protocol error with no `[TAG]:` prefix, which this daemon's own refusals always have). */
export function hubLacksFolders(reply: { code: string; message: string }): boolean {
  return reply.message.includes("a sync token only syncs sessions") || reply.code === "invalid_command" && !reply.message.startsWith("[")
}
