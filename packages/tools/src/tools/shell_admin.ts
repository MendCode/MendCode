import { z } from "zod"
import type { ElevatedBinding } from "../elevated/binding"
import { defineTool } from "../tool"
import { errorMessage, fail, resolvePath } from "../util"

/** The tool's name: the engine keeps it behind `tool_search` and off sub-agents, the daemon takes its card's answer only from a local terminal. */
export const ADMIN_SHELL_TOOL = "shell_admin"
const DEFAULT_TIMEOUT_MS = 120_000
const MAX_TIMEOUT_MS = 600_000
/** What each card showed, by call (its id, so the same command asked twice has two): the run binds again and must match it exactly. Bounded; an entry is used once. */
const shown = new Map<string, ElevatedBinding>()
const SHOWN_MAX = 32

const keyOf = (callId: string | undefined, argv: readonly string[], cwd: string, reason: string, timeoutMs: number) => JSON.stringify([callId ?? null, argv, cwd, reason, timeoutMs])
const refusedHere = "only the main agent of a turn the user typed in their own terminal on this machine can ask for admin rights: not a sub-agent, a loop, a goal's own turn, a notice, a remote device, a peer or a bot channel. Say in your reply which command needs admin rights and why; the user can ask for it here, in a message typed in MendCode on this machine"

export default defineTool({
  name: "shell_admin",
  description:
    "Run one command as administrator (root, like sudo) on this machine. The user approves the exact argv, folder and reason on a card, then signs in in the system's own dialog (macOS admin dialog, Linux polkit); MendCode never sees the password. " +
    "Use it instead of sudo in shell, which is refused. argv runs as given with no shell (use [\"/bin/sh\",\"-c\",\"…\"] only when you need a pipeline); a bare name is looked up in a fixed root PATH, so give a path for programs elsewhere. Fixed environment, no input; output and exit as in shell. One card per call, never remembered. Not for sub-agents, remote prompts or headless machines.",
  permission: "execute",
  approval: "always",
  args: z.strictObject({
    argv: z.array(z.string().min(1).max(8192).refine((word) => !word.includes("\0"), "no NUL bytes")).min(1).max(256).describe("Program and its arguments, run exactly as given"),
    reason: z.string().min(1).max(500).describe("Why it needs admin rights, shown to the user"),
    workdir: z.string().optional().describe("Working directory (default: project root)"),
    timeoutMs: z.number().int().min(1_000).max(MAX_TIMEOUT_MS).optional().describe(`Time limit once it runs (default ${DEFAULT_TIMEOUT_MS})`),
  }),
  refusalFor(_args, context) {
    if (context?.attended !== true) return refusedHere
    return undefined
  },
  async preview({ argv, reason, workdir, timeoutMs }, context) {
    const { elevationMethod, dialogName } = await import("../elevated/runner")
    const method = elevationMethod()
    if (!context.elevation && "refusal" in method) return `Refused: ${method.refusal}`
    const dialog = context.elevation?.dialog ?? dialogName(method as Exclude<typeof method, { refusal: string }>)
    const { bindElevated, describeBinding } = await import("../elevated/binding")
    const cwd = workdir ? resolvePath({ cwd: context.cwd, path: workdir }) : context.cwd
    const limit = timeoutMs ?? DEFAULT_TIMEOUT_MS
    const bound = await bindElevated({ argv, cwd })
    if (!bound.ok) return `Refused: ${bound.error}. Approving runs nothing.`
    shown.set(keyOf(context.callId, argv, cwd, reason, limit), bound.binding)
    if (shown.size > SHOWN_MAX) shown.delete(shown.keys().next().value!)
    return describeBinding({ binding: bound.binding, reason, timeoutMs: limit, dialog })
  },
  async execute({ argv, reason, workdir, timeoutMs }, context) {
    const title = `admin: ${argv.join(" ").slice(0, 56)}`
    if (context.signal.aborted) return fail({ title, message: "cancelled" })
    if (context.attended !== true) return fail({ title, message: `refused: ${refusedHere}` })
    const cwd = workdir ? resolvePath({ cwd: context.cwd, path: workdir }) : context.cwd
    const limit = timeoutMs ?? DEFAULT_TIMEOUT_MS
    const key = keyOf(context.callId, argv, cwd, reason, limit)
    const approved = shown.get(key)
    shown.delete(key)
    if (!approved) return fail({ title, message: "refused: this call was not shown on an approval card; call shell_admin again" })
    try {
      const [{ bindElevated, sameBinding }, runner] = await Promise.all([import("../elevated/binding"), import("../elevated/runner")])
      const method = runner.elevationMethod()
      if (!context.elevation && "refusal" in method) return fail({ title, message: `refused: ${method.refusal}` })
      // Bound again now: a program, folder or argv that changed since the card runs nothing.
      const now = await bindElevated({ argv, cwd })
      if (!now.ok) return fail({ title, message: `refused: ${now.error}` })
      if (!sameBinding(approved, now.binding)) return fail({ title, message: "refused: the program, its folder or its arguments changed after the user approved them; nothing ran. Call shell_admin again for a new card" })
      if (context.signal.aborted) return fail({ title, message: "cancelled" })
      const launcher = context.elevation ?? runner.systemLauncher(method as Exclude<typeof method, { refusal: string }>)
      const outcome = await runner.runElevated({ binding: now.binding, launcher, timeoutMs: limit, signal: context.signal, onOutput: context.onOutput, prompt: `MendCode asks to run as administrator: ${argv.join(" ").slice(0, 200)}` })
      return { output: outcome.output, truncated: outcome.truncated, title, isError: outcome.isError, meta: { elevated: true, status: outcome.status, ...(outcome.exitCode !== undefined ? { exitCode: outcome.exitCode } : {}), durationMs: outcome.durationMs } }
    } catch (error) {
      return fail({ title, message: `cannot run as administrator: ${errorMessage(error)}` })
    }
  },
})
