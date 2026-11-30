import type { CommandInput } from "@mendcode/client"

/** Commands that read this machine's copy of a project folder; for a chat the sync hub owns they are asked of the hub (docs/sync.md, "Reading a hub chat's folder"). */
export const HUB_READS: ReadonlySet<string> = new Set(["changes.query", "changes.file", "git.status", "files.search", "file.view", "background.list"])

export type HubChat = { sessionId: string; directory: string }

/**
 * The command with the hub chat named, when it reads the open hub chat's own folder (or asks for its background work). Any other command, a read
 * of another folder, or no hub chat open leaves it as it was, so a daemon that does not know the field is never sent it.
 */
export function withHubChat<T extends CommandInput>(command: T, chat: HubChat | undefined): T {
  if (!chat || !HUB_READS.has(command.type) || (command as { sessionId?: string }).sessionId !== undefined) return command
  const directory = (command as { directory?: string }).directory
  if (command.type !== "background.list" && (directory === undefined || directory.replace(/\/+$/, "") !== chat.directory.replace(/\/+$/, ""))) return command
  return { ...command, sessionId: chat.sessionId }
}
