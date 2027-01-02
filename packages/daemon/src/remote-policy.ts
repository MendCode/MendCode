import type { TurnOptions } from "@mendcode/protocol"

export function remoteExecutionCommand(type: string): boolean {
  return ["tools.trust", "profiles.install", "profiles.capture", "lsp.install", "profiles.remove", "profiles.restore", "profiles.enable", "profiles.resource", "profiles.preview", "profiles.install-catalog", "profiles.install-source", "profiles.add-source", "profiles.remove-source", "profiles.refresh", "profiles.disable-all", "mcp.decide"].includes(type)
}

const EXECUTION_SETTINGS = ["acpAgents", "remoteEngines", "tier", "features", "experimental", "tools", "threadMcp", "disabledExtensions", "disabledProfiles", "disabledProfileResources", "sandbox", "trustedToolDirs", "allowedHttpHookUrls", "permission", "permissionAllow", "smartSandboxTrust", "engineSafetyPrompts", "engineEnvironment", "ownLogins", "projectConfig"]
/** Proxy, shell and web policy: set on the machine that runs the commands, never by a remote client. */
export const REMOTE_HOST_SETTINGS = ["proxy", "shellEnvironment", "shellCommandPrefix", "loginShell", "web"]
/** Every key `settings.set` refuses to a remote or a peer client, whichever rule refuses it. */
const LOCAL_ONLY_SETTINGS = new Set([...EXECUTION_SETTINGS, ...REMOTE_HOST_SETTINGS, "additionalDirectories", "worktreeGcDays", "prReview"])

/** Host execution switches cannot be changed by either kind of authenticated peer. */
export function remoteExecutionSettings(patch: object): boolean {
  return EXECUTION_SETTINGS.some((key) => key in patch)
}

/** The keys of `patch` only a local terminal may set. */
export function localOnlySettings(patch: object): string[] {
  return Object.keys(patch).filter((key) => LOCAL_ONLY_SETTINGS.has(key))
}

// Persisted prompts and inherited limits from before Huddle carry this complete set.
const previousPeerTools = ["threads", "profiles", "packages", "pr_watch", "review_config", "pr_review", "session_meta", "graph_*", "webfetch", "memory", "memory_graph", "remember", "workflow_script", "today", "tell"]

export function needsHuddleExclusion(excluded: readonly string[] = []): boolean {
  return excluded.includes("huddle") === false && previousPeerTools.every((name) => excluded.includes(name))
}

/** Native turns from a peer must not acquire the new host-local tool surfaces. */
export function remoteTurnOptions(options?: TurnOptions): TurnOptions {
  return { ...options, excludeTools: [...new Set([...(options?.excludeTools ?? []), ...previousPeerTools, "huddle"])] }
}

/**
 * Why a restricted turn may not start a sub-agent on another engine, worded for the model that asked: the session stays on this
 * machine, only the latest prompt came from a remote client, and a model on MendCode's own engine works right away.
 */
export function crossEngineRemoteRefusal(engine: string): string {
  return `cross-engine sub-agents are local only: the latest prompt in this chat came from a remote client (another device, a tunnel, a bot, or an app without this machine's local key), and a ${engine} sub-agent would run ${engine}'s own tools on this machine outside the limits a remote prompt has. The chat itself is still local and nothing is broken. Use a model on MendCode's own engine for this sub-agent (\`mendcode models\` lists them), or the user sends the prompt from this machine's terminal or app.`
}

export function continuationTurnOptions(options: TurnOptions | undefined, restricted: boolean): TurnOptions | undefined {
  return restricted ? remoteTurnOptions(options) : options
}

/** Whether a full-access remote client may run turns on this engine key: the host lists "pi", "opencode", "cursor", "acp" (every configured agent) or "acp:<agent>" in the local-only `remoteEngines` setting. Nothing is listed by default. */
export function remoteEngineAllowed(allowed: readonly string[] | undefined, engine: string): boolean {
  if (!allowed?.length) return false
  return allowed.includes(engine) || engine.startsWith("acp:") && allowed.includes("acp")
}

/**
 * Stable codes for what a remote client may not do. The code is the first thing in the refusal's message, `[REMOTE:<code>]: <reason>`,
 * so a client matches on it instead of on the words (the error frame itself has no extra field: older clients reject unknown ones).
 * Codes are never renamed or reused; a new refusal gets a new code (docs/remote.md, "Refusal codes").
 */
export const REMOTE_REFUSAL = {
  memory_local_only: "memory is read and written on the machine it belongs to; local only",
  bots_edit_local_only: "making, editing and teaching bots is local only (bots hold connector logins and persistent instructions); listing them is allowed",
  git_commit_requires_full_token: "commits run git and the repository's hooks; a full token may commit, a sync or run token may not",
  git_folder_unknown: "commits are made only in a project folder this daemon already works in",
  git_push_local_only: "push, publish and pull requests use this machine's own git and gh logins and the network; local only",
  git_init_local_only: "initializing a repository is local only",
  engine_local_only: "this engine runs its own tools on the host and is not listed in the host's remoteEngines setting",
  engine_acp_not_listed: "this ACP agent runs local tools; the host lists it (or acp) in remoteEngines to allow it",
  engine_pi_not_listed: "pi runs local tools; the host lists it in remoteEngines to allow it",
  pty_disabled: "PTY disabled: terminals are off on this daemon; the host turns them on with server.pty in remote.json",
  pty_folder_unknown: "terminals open only in a registered workspace or a project folder this daemon already works in",
  pty_requires_full_token: "Full token required: a read-only or sync token cannot open terminals",
  run_token_scope: "a sync or run token sends only the commands its scope lists",
} as const
export type RemoteRefusalCode = keyof typeof REMOTE_REFUSAL

/** The message of a remote refusal: `[REMOTE:code]: reason`. */
export function remoteRefusal(code: RemoteRefusalCode): string {
  return `[REMOTE:${code}]: ${REMOTE_REFUSAL[code]}`
}

/** The stable code at the start of a refusal message, or undefined. */
export function remoteRefusalCode(message: string): RemoteRefusalCode | undefined {
  const code = /^\[REMOTE:([a-z_]+)\]/.exec(message)?.[1]
  return code && code in REMOTE_REFUSAL ? code as RemoteRefusalCode : undefined
}

/** A peer that may act on the host: a full token or a `--sync --run` token. Read-only, plain sync and bot tokens are not. */
export function runCapablePeer(peer: { readOnly: boolean; scope?: "sync" | "sync-run" | "bot" | undefined } | undefined): boolean {
  return peer !== undefined && !peer.readOnly && (peer.scope === undefined || peer.scope === "sync-run")
}

/** Why a remote client may not run a turn on this model, or undefined. Pi, opencode, Cursor and ACP agents run only when the host lists them in `remoteEngines` (ACP agents also for `directLocal`). */
export function remoteEngineRefusal(input: { engine: string | undefined; model: string; allowed: readonly string[] | undefined; directLocal?: boolean }): string | undefined {
  const { engine, model, allowed, directLocal } = input
  if (engine === "opencode" || engine === "cursor") return remoteEngineAllowed(allowed, engine) ? undefined : remoteRefusal("engine_local_only")
  if (engine === "pi") return remoteEngineAllowed(allowed, "pi") ? undefined : remoteRefusal("engine_pi_not_listed")
  // The machine's own user at the loopback port (full token, no tunnel in between) runs ACP agents like a local terminal does.
  if (model.startsWith("acp:")) return directLocal || remoteEngineAllowed(allowed, model.split("/")[0]!) ? undefined : remoteRefusal("engine_acp_not_listed")
  return undefined
}
