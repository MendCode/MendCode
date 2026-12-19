import path from "node:path"
import { localEndpointPath } from "@mendcode/client/local-endpoint"
import { CLIENT_CONTRACT_VERSION } from "./client-contract"
import { runInherited } from "./launcher"

/**
 * A replaceable terminal (docs/build-your-own-tui.md): `--tui CMD`, `MENDCODE_TUI` or `tuiCommand` in `<dataDir>/tui/profile.json`
 * launch the user's own program instead of the built-in terminal; the first one present wins. `--tui builtin` (or `MENDCODE_TUI=builtin`)
 * forces the built-in one for a run. Nothing here is read unless one of the three is set, and only the user's own files and flags
 * can set it: a project's files never do.
 */
export const BUILTIN_TUI = "builtin"

/** The command that replaces the built-in terminal, or undefined for the built-in one. */
export function resolveTuiCommand(input: { flag?: string | undefined; env?: string | undefined; profile?: string | undefined }): string | undefined {
  for (const value of [input.flag, input.env, input.profile]) {
    const text = value?.trim()
    if (!text) continue
    return text === BUILTIN_TUI ? undefined : text
  }
  return undefined
}

/** What the replacement program is told: where the daemon is, which project and session, and the contract version it may rely on (docs/client-contract.md). */

export function customTuiEnvironment(input: { env: Record<string, string | undefined>; dir: string; socketPath: string; tcp: boolean; project: string; session?: string | undefined }): Record<string, string> {
  const base = Object.fromEntries(Object.entries(input.env).filter((entry): entry is [string, string] => entry[1] !== undefined))
  return {
    ...base,
    MENDCODE_CLIENT_CONTRACT: CLIENT_CONTRACT_VERSION,
    MENDCODE_DATA_DIR: input.dir,
    MENDCODE_PROJECT: input.project,
    MENDCODE_TRANSPORT: input.tcp ? "tcp" : "unix",
    ...(input.tcp ? { MENDCODE_ENDPOINT_FILE: localEndpointPath(input.dir) } : { MENDCODE_SOCKET: input.socketPath }),
    ...(input.session ? { MENDCODE_SESSION: input.session } : {}),
  }
}

/** The shell invocation that runs the user's command line. */
export function customTuiArgv(command: string, platform: string = process.platform): string[] {
  return platform === "win32" ? ["cmd", "/c", command] : ["/bin/sh", "-c", command]
}

/** Starts the daemon if needed, runs the user's program in this terminal and returns its exit code. */
export async function runCustomTui(input: { command: string; dir: string; project: string; session?: string | undefined; ensure: () => Promise<{ socketPath: string; tcp: boolean; dir: string }>; env?: Record<string, string | undefined> }): Promise<number> {
  const daemon = await input.ensure()
  return await runInherited({
    command: customTuiArgv(input.command),
    cwd: input.project,
    env: customTuiEnvironment({ env: input.env ?? process.env, dir: path.resolve(daemon.dir), socketPath: daemon.socketPath, tcp: daemon.tcp, project: input.project, session: input.session }),
  })
}
