import type { TurnInput } from "@mendcode/kernel"
import type { PermissionMode } from "@mendcode/protocol"
import { shiftPlaced } from "@mendcode/protocol/wire"
import { capPermission, type AgentProfile } from "@mendcode/engine-native"

/**
 * Per-turn changes for a turn that runs on an engine MendCode does not run itself (Claude Code, an ACP agent). Those
 * engines own their tools and context, so what MendCode can apply is the agent's permission ceiling (a `plan` agent
 * makes the turn read-only) and its instructions, which go in front of the message the engine receives. The message
 * the user sees, and the authority text the permission checks read, stay as typed.
 *
 * The ceiling is read live (`current`, the agent the session has now): applying a plan changes the session's mode and
 * agent in the middle of the turn, and a ceiling captured at its start would keep the turn read-only after the approval.
 *
 * `planApproved`: the message named the plan agent for this turn only. An engine changes the mode when the user approves its
 * plan, and from then on that agent no longer counts. Until the session has the mode they chose, the turn gets no more than it.
 */
export function withExternalAgent(turn: TurnInput, profile: Pick<AgentProfile, "name" | "prompt" | "permission"> | undefined, current?: () => Pick<AgentProfile, "permission"> | undefined, planApproved?: () => void): TurnInput {
  if (!profile) return turn
  const instructions = profile.prompt.trim()
  const text = instructions ? `[Instructions of agent "${profile.name}" for this message]\n${instructions}\n[End of agent instructions]\n\n${turn.text}` : turn.text
  const attachments = shiftPlaced(turn.attachments, text.length - turn.text.length)
  const cap = profile.permission
  if (!cap && !current) return { ...turn, text, attachments }
  let chosen: PermissionMode | undefined
  return {
    ...turn, text, attachments,
    permissionMode: () => {
      const mode = turn.permissionMode()
      if (mode === chosen) chosen = undefined
      return capPermission(capPermission(mode, chosen), current ? current()?.permission : cap)
    },
    ...(planApproved ? { setPermissionMode: (mode: PermissionMode) => {
      chosen = mode
      turn.setPermissionMode(mode)
      if (mode !== "plan") planApproved()
    } } : {}),
  }
}

/**
 * Conversation the engine did not run (a switch of engine, a fork, a merged fork) goes in front of the user's message as
 * quoted context. The message itself is never changed or shortened, and the authority text the permission checks read
 * stays as typed.
 */
export function withHandoff(turn: TurnInput, blocks: readonly string[]): TurnInput {
  if (!blocks.length) return turn
  const text = `${blocks.join("\n\n")}\n\n${turn.text}`
  return { ...turn, text, attachments: shiftPlaced(turn.attachments, text.length - turn.text.length) }
}
