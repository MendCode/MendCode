import type { QuietCommand } from "./quiet-commands"
import { describeTask, type BackgroundTaskInfo } from "@mendcode/tools"

const TAIL_LINES = 20

/** Hides the secrets of a text. It runs before anything is cut: half a secret is not recognised any more. */
type Mask = (text: string) => string
const same: Mask = (text) => text

/**
 * Whether a queued notice is one of those below. The queue is stored without the "nobody waits on a reply" mark, so a restored
 * session recognises its background notices by how they open and keeps sending them with the user's next message.
 */
export function isBackgroundNotice(text: string): boolean {
  return /^\[(background task|monitor|loop|quiet command) /.test(text)
}

/** The message a session gets once when a command it started has done nothing for minutes (`quiet-commands.ts`). */
export function quietNotice(quiet: QuietCommand, mask: Mask = same) {
  const minutes = Math.max(1, Math.round(quiet.quietMs / 60_000))
  return [
    `[quiet command ${quiet.name} (pid ${quiet.pid}): no activity for ${minutes} min]`,
    mask(quiet.command).replace(/\s+/g, " ").trim().slice(0, 200),
    `It is alive but has used no CPU and started nothing, so it may be stuck, and what waits for it too. It was not stopped. Check it; if it hangs, stop that pid, and run it again with a time limit.`,
  ].join("\n")
}

/** The message a session gets while a monitored task (`shell_monitor`) prints matching lines. */
export function watchNotice(task: BackgroundTaskInfo, lines: string[], final: boolean, mask: Mask = same) {
  const command = mask(task.command).split("\n")[0]!.slice(0, 120)
  return [
    `[monitor ${task.id}: ${command}]`,
    ...lines,
    final ? "(monitor stopped: message limit reached; call shell_monitor again to keep watching)" : `(shell_monitor ${task.id} with stop ends this)`,
  ].join("\n")
}

/**
 * The message a session gets when one of its background tasks ends on its own: what ended, how, and the
 * end of its output, so the agent can often act without another tool call.
 */
export function backgroundNotice(task: BackgroundTaskInfo, tail: string, now = Date.now(), mask: Mask = same) {
  const lines = mask(tail).replace(/\s+$/, "").split("\n").slice(-TAIL_LINES)
  const command = mask(task.command).split("\n")[0]!.slice(0, 200)
  return [
    `[background task ${describeTask(task, now)}: ${command}]`,
    ...(lines.join("").trim() ? ["last output:", ...lines] : ["no output"]),
    `(shell_output ${task.id} reads anything not shown)`,
  ].join("\n")
}
