import { readFileSync } from "node:fs"
import { AGENT_LIMIT_CAPABILITY, AGENT_ORIGIN_CAPABILITY, agentCommandClass, agentRefusal, agentRefusalFor, capPermission, permissionRank, type Command, type PermissionMode, type SessionId, type SessionOrigin } from "@mendcode/protocol"
import { agentProcesses } from "@mendcode/tools"

/**
 * Who is on the other end of a local connection (docs/permissions.md). The daemon does not take the client's word: it reads
 * the peer's process id from the socket and looks for it among the processes sessions started. A client is agent-origin when
 * it descends from one of them, belongs to the terminal session one of them led (also after that leader ended), carries the
 * file-size mark below this daemon's own limit, or says so itself. A terminal the user opened through the daemon is theirs.
 *
 * Limits, stated plainly: this identifies clients that come from a session's shell. Code running as the same OS user can
 * still edit the data directory, or hand the command to another service (cron, launchd, a terminal multiplexer); on macOS a
 * hand-written client that both leaves its terminal session and reparents itself is not recognised (Linux reads its limit).
 */
export type AgentOrigin = { via: "process" | "terminal-session" | "descendant" | "limit" | "declared"; sessionId?: string | undefined; pid?: number | undefined }

const ORIGIN_CAPABILITY = AGENT_ORIGIN_CAPABILITY
const LIMIT_CAPABILITY = AGENT_LIMIT_CAPABILITY

type Native = { peerPid(fd: number): number | undefined; sessionOf(pid: number): number | undefined; parentOf(pid: number): number | undefined; /** The process's name, and whether it is in the foreground of a controlling terminal. */ terminalOf?(pid: number): { name: string; front: boolean } | undefined }

function loadNative(platform: string): Native | undefined {
  if (platform !== "darwin" && platform !== "linux") return undefined
  try {
    const { dlopen, FFIType, ptr } = require("bun:ffi") as typeof import("bun:ffi")
    const symbols = {
      getsockopt: { args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      getsid: { args: [FFIType.i32], returns: FFIType.i32 },
      ...(platform === "darwin" ? { proc_pidinfo: { args: [FFIType.i32, FFIType.i32, FFIType.u64, FFIType.ptr, FFIType.i32], returns: FFIType.i32 } } : {}),
    } as const
    let library: { symbols: Record<string, (...args: never[]) => unknown> } | undefined
    for (const name of platform === "darwin" ? ["libSystem.B.dylib"] : ["libc.so.6", `libc.musl-${process.arch === "arm64" ? "aarch64" : "x86_64"}.so.1`]) {
      try { library = dlopen(name, symbols) as never; break } catch {}
    }
    if (!library) return undefined
    const call = library.symbols as unknown as { getsockopt(fd: number, level: number, name: number, value: unknown, length: unknown): number; getsid(pid: number): number; proc_pidinfo?(pid: number, flavor: number, arg: bigint, buffer: unknown, size: number): number }
    return {
      peerPid(fd) {
        // macOS: SOL_LOCAL / LOCAL_PEERPID answers a pid. Linux: SOL_SOCKET / SO_PEERCRED answers { pid, uid, gid }.
        const value = new Int32Array(3)
        const length = new Uint32Array([platform === "darwin" ? 4 : 12])
        const status = platform === "darwin" ? call.getsockopt(fd, 0, 2, ptr(value), ptr(length)) : call.getsockopt(fd, 1, 17, ptr(value), ptr(length))
        return status === 0 && value[0]! > 1 ? value[0]! : undefined
      },
      sessionOf(pid) {
        const session = call.getsid(pid)
        return session > 1 ? session : undefined
      },
      parentOf(pid) {
        if (platform === "linux") {
          try {
            const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
            const parent = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1])
            return parent > 1 ? parent : undefined
          } catch { return undefined }
        }
        // PROC_PIDTBSDINFO: struct proc_bsdinfo (136 bytes); pbi_ppid is its fifth 32-bit field.
        const info = new Uint32Array(34)
        const parent = call.proc_pidinfo!(pid, 3, 0n, ptr(info), 136) === 136 ? info[4]! : 0
        return parent > 1 ? parent : undefined
      },
      terminalOf(pid) {
        if (platform === "linux") {
          try {
            const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
            const end = stat.lastIndexOf(")")
            // After the name: state, parent, process group, session, terminal, the terminal's foreground group.
            const fields = stat.slice(end + 2).split(" ")
            return { name: stat.slice(stat.indexOf("(") + 1, end), front: Number(fields[4]) !== 0 && fields[5] === fields[2] }
          } catch { return undefined }
        }
        // The same struct: pbi_comm at byte 48 (16 bytes), then pbi_pgid, pbi_pjobc, e_tdev and e_tpgid from its 26th field on.
        const info = new Uint32Array(34)
        if (call.proc_pidinfo!(pid, 3, 0n, ptr(info), 136) !== 136) return undefined
        const name = Buffer.from(info.buffer, 48, 16).toString("latin1").split("\0")[0]!
        return { name, front: info[27] !== 0 && info[27] !== 0xffffffff && info[28] === info[25] }
      },
    }
  } catch { return undefined }
}

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM" }
}

/** This process's hard file-size limit in bytes; Infinity when there is none or it cannot be read. */
export function ownFileLimit(): number {
  try {
    const hard = (process.report?.getReport() as { userLimits?: { file_size_blocks?: { hard?: unknown } } } | undefined)?.userLimits?.file_size_blocks?.hard
    return typeof hard === "number" && Number.isFinite(hard) ? hard : Infinity
  } catch { return Infinity }
}

function procFileLimit(pid: number | "self"): number | undefined {
  try {
    const line = readFileSync(`/proc/${pid}/limits`, "utf8").split("\n").find((entry) => entry.startsWith("Max file size"))
    const hard = line?.trim().split(/\s{2,}/)[2]
    return hard === undefined ? undefined : hard === "unlimited" ? Infinity : Number(hard)
  } catch { return undefined }
}

export function createPeerOrigin(options: { pid?: number; platform?: string; descendants?: boolean; native?: Native | undefined } = {}) {
  const daemonPid = options.pid ?? process.pid
  const platform = options.platform ?? process.platform
  let native: Native | undefined | null = "native" in options ? options.native ?? null : undefined
  const load = () => (native === undefined ? (native = loadNative(platform) ?? null) : native) ?? undefined
  let ownLimit: number | undefined
  return {
    /** Whether a peer's process can be read here at all; without it only the client's own declaration is left. */
    available: () => load() !== undefined,
    /** The origin of the client on socket `fd`: an agent-origin, or undefined for the user (and for a peer that cannot be read). */
    resolve(fd: number | undefined): AgentOrigin | undefined {
      const os = typeof fd === "number" && fd >= 0 ? load() : undefined
      const pid = os?.peerPid(fd!)
      if (!os || !pid || pid === daemonPid) return undefined
      // Nearest first: a terminal the user opened inside a session's process tree is still the user's, and the other way round.
      for (let cursor: number | undefined = pid, depth = 0; cursor && depth < 64; cursor = os.parentOf(cursor), depth++) {
        if (cursor === daemonPid) return options.descendants ? { via: "descendant", pid } : undefined
        if (agentProcesses.findUser(cursor, alive)) return undefined
        const started = agentProcesses.findAgent(cursor, alive)
        if (started) return { via: "process", sessionId: started.sessionId, pid }
      }
      // Reparented (its parent ended, or it forked away): the terminal session it still belongs to names who started it.
      const session = os.sessionOf(pid)
      if (session) {
        if (agentProcesses.findUser(session, alive)) return undefined
        const leader = agentProcesses.findAgent(session, alive)
        if (leader) return { via: "terminal-session", sessionId: leader.sessionId, pid }
      }
      if (platform === "linux") {
        const peer = procFileLimit(pid)
        ownLimit ??= procFileLimit("self") ?? Infinity
        if (peer !== undefined && peer < ownLimit) return { via: "limit", pid }
      }
      return undefined
    },
    /**
     * Whether the client on socket `fd` is in the foreground of a terminal of this machine right now, read from its process and not
     * from what it says: a background script or a service is not, nor is a terminal reached over SSH. Unreadable answers no.
     */
    atTerminal(fd: number | undefined): boolean {
      const os = typeof fd === "number" && fd >= 0 ? load() : undefined
      const pid = os?.peerPid(fd!)
      if (!os?.terminalOf || !pid || os.terminalOf(pid)?.front !== true) return false
      for (let cursor: number | undefined = pid, depth = 0; cursor && depth < 64; cursor = os.parentOf(cursor), depth++) if (/^sshd\b/.test(os.terminalOf(cursor)?.name ?? "")) return false
      return true
    },
    /** What the client says about itself in `hello`. It can only add the restriction, never lift it. */
    declared(capabilities: readonly string[]): AgentOrigin | undefined {
      if (capabilities.includes(ORIGIN_CAPABILITY)) return { via: "declared" }
      const limit = Number(capabilities.find((entry) => entry.startsWith(LIMIT_CAPABILITY))?.slice(LIMIT_CAPABILITY.length))
      return Number.isFinite(limit) && limit > 0 && limit < ownFileLimit() ? { via: "limit" } : undefined
    },
  }
}

const MAX_CREATED = 2000
const ATTACHMENTS = new Set<string>(["attachment.add", "attachment.put", "attachment.paste", "attachment.upload", "attachment.stage"])

/**
 * What an agent-origin client may do. `open` commands pass, `owner` commands never do, and session work is held to the
 * calling session's own permission mode: it cannot approve a request, raise a mode above its own, drive a session that has
 * more authority than it has, or delete, archive or rename a session it did not start. A caller whose session is unknown
 * counts as `ask`.
 */
export function createAgentGate(input: {
  modeOf(sessionId: SessionId): PermissionMode | undefined
  /** Keeps which session started a child, so the link outlives the daemon. */
  launchers?: { get(child: string): string | undefined; set(child: string, launcher: string): void }
  startedBy?(child: SessionId): string | undefined
  /** The running sub-agents a stop of `target` would reach too. */
  below?(target: SessionId): { taskId: string; parentId: string; background: boolean }[]
}) {
  /** Sessions started by agent-origin clients, with the session that started each ("" when unknown). The known launchers are also kept in `input.launchers`; one started by a caller whose session is unknown is not. */
  const created = new Map<string, string>()
  const launcherFor = (target: string): string | undefined => created.get(target) ?? input.launchers?.get(target)
  function descendant(caller: string, target: string) {
    for (let depth = 0; depth < 32; depth++) {
      const parent = launcherFor(target) ?? input.startedBy?.(target as SessionId)
      if (!parent) return false
      if (parent === caller) return true
      target = parent
    }
    return false
  }
  const ceiling = (origin: AgentOrigin): PermissionMode => (origin.sessionId ? input.modeOf(origin.sessionId as SessionId) : undefined) ?? "ask"
  const mine = (origin: AgentOrigin, target: string) => target === origin.sessionId || launcherFor(target) === (origin.sessionId ?? "")
  const within = (origin: AgentOrigin, target: string) => mine(origin, target) || permissionRank(input.modeOf(target as SessionId) ?? "full") <= permissionRank(ceiling(origin))
  const refuse = (what: string, type?: string) => `[DAEMON]: ${agentRefusal({ what, ...(type ? agentRefusalFor(type) : {}) })}`
  return {
    ceiling,
    /** The mode a session this client starts gets: the usual one, never above the caller's own. */
    cap: (origin: AgentOrigin, mode: PermissionMode): PermissionMode => capPermission(mode, ceiling(origin)),
    /** Whether this calling session (known by id) started `target`. */
    startedHere: (origin: AgentOrigin, target: string) => Boolean(origin.sessionId) && launcherFor(target) === origin.sessionId,
    /** The session that started `target` from its shell, or undefined (unknown, or started by a caller whose session was not known). */
    launcherOf: (target: string): string | undefined => launcherFor(target) || undefined,
    started(origin: AgentOrigin, sessionId: string) {
      created.set(sessionId, origin.sessionId ?? "")
      if (origin.sessionId) input.launchers?.set(sessionId, origin.sessionId)
      if (created.size > MAX_CREATED) created.delete(created.keys().next().value!)
    },
    /** Why `command` is refused to this client; undefined when it may run. */
    check(origin: AgentOrigin, command: Command): string | undefined {
      const kind = agentCommandClass(command.type)
      if (kind === "open") return undefined
      if (kind === "owner") return refuse(`${command.type} changes what only the user decides (permissions, settings, credentials, extensions, scheduled work, other sessions or the daemon)`, command.type)
      if (command.type === "session.create") return undefined
      // Storing a file the caller's own shell can already read grants nothing: a session-less attachment counts as the caller's own.
      const target = "sessionId" in command && typeof command.sessionId === "string" ? command.sessionId : ATTACHMENTS.has(command.type) ? origin.sessionId : undefined
      if (!target) return refuse(`${command.type} without a session`)
      const level = ceiling(origin)
      // A stop reaches down the tree: one sub-agent above the caller there refuses it all. A turn cancel stops only the
      // sub-agents joined to the target by foreground links, and none when it spares them.
      const outranked = (all: boolean) => {
        const tasks = input.below?.(target as SessionId) ?? []
        const reached = new Set<string>([target])
        if (!all) for (let size = 0; size < reached.size; ) {
          size = reached.size
          for (const task of tasks) if (!task.background && reached.has(task.parentId)) reached.add(task.taskId)
        }
        return tasks.some((task) => (all || reached.has(task.taskId)) && permissionRank(input.modeOf(task.taskId as SessionId) ?? "full") > permissionRank(level))
      }
      const over = `a sub-agent under it has more authority than this chat (${level})`
      if (command.type === "session.control") {
        if (command.action !== "stop") return `[DAEMON]: Ask the user to ${command.action} this chat; only the user can do that.`
        const mode = input.modeOf(target as SessionId)
        if (!origin.sessionId || !mode || !descendant(origin.sessionId, target)) return `[DAEMON]: Ask the user to stop ${target}; this chat did not open it.`
        if (permissionRank(mode) > permissionRank(level)) return `[DAEMON]: Ask the user to stop ${target}; it has more authority than this chat (${level}).`
        return outranked(true) ? `[DAEMON]: Ask the user to stop ${target}; ${over}.` : undefined
      }
      if (command.type === "request.resolve" && command.decision.kind !== "deny") return refuse(`${command.type} (${command.decision.kind}): a session cannot answer an approval, a question or a plan review on the user's behalf`)
      if (command.type === "session.permission.set" && permissionRank(command.mode) > permissionRank(level)) return refuse(`session.permission.set ${command.mode}: above the calling session's own mode (${level})`)
      if (command.type === "session.delete" || command.type === "session.archive" || command.type === "session.rename") return mine(origin, target) ? undefined : refuse(`${command.type} on a session the caller did not start`)
      if (command.type === "turn.cancel" && !command.spareAgents && outranked(false)) return refuse(`turn.cancel: ${over}`)
      return within(origin, target) ? undefined : refuse(`${command.type} on a session with more authority than the caller's own mode (${level})`)
    },
  }
}

/**
 * Where a connection's messages and sessions come from, for `sessions.origin` and `queue.added.origin` (docs/sessions.md).
 * Never the client's word alone: an agent-origin connection (read from the socket's process) is `agent`; a token-holding remote
 * or peer client and the user's own terminal (it declared `extension-dialogs`, which only a local non-agent client may use)
 * are `tui`; anything else local is `cli`. What `hello` says (a name ending in `-bridge`, `caller:agent`) can only move a
 * `cli` client to `agent`, so no claim can make a script look like a person.
 */
export function connectionOrigin(connection: { dialogs?: boolean | undefined; agent?: unknown; remoteAddress?: string | undefined; peer?: unknown; client?: { name: string; callerAgent: boolean } | undefined }): SessionOrigin {
  if (connection.agent) return "agent"
  if (connection.remoteAddress || connection.peer || connection.dialogs === true) return "tui"
  return connection.client?.callerAgent || connection.client?.name.endsWith("-bridge") ? "agent" : "cli"
}

/** A client with a token that no person types in: an HTTP client, or the token of a bot. */
export const isProgram = (connection: { remoteAddress?: string | undefined; peer?: { scope?: string | undefined } | undefined }) => connection.remoteAddress === "http" || connection.peer?.scope === "bot"

/** The user's own interactive terminal: it draws cards, is local, and is neither a session's shell nor a remote or peer client. */
export const isHumanTerminal = (connection: { dialogs?: boolean | undefined; agent?: unknown; remoteAddress?: string | undefined; peer?: unknown }) =>
  connection.dialogs === true && !connection.agent && !connection.remoteAddress && !connection.peer

type Presence = { dialogs?: boolean | undefined; agent?: unknown; remoteAddress?: string | undefined; peer?: { readOnly?: boolean | undefined; scope?: string | undefined } | undefined; subscriptions: { has(sessionId: never): boolean } }
/** A person's screen that can answer: their own terminal, or a paired phone or computer that may write (an HTTP client and a bot are programs). */
const personScreen = (connection: Presence) => isHumanTerminal(connection) || (connection.remoteAddress !== undefined && !isProgram(connection) && connection.peer !== undefined && !connection.peer.readOnly)

/**
 * Whether a person will answer a session's approval, so it waits for them (unattended-requests.ts): they have the session open, they
 * typed in it from their own screen (`typed`), or it is a chat of a person's (`human`) while a screen of theirs is open on any chat.
 */
export function personAnswers(input: { sessionId: string; connections: Iterable<Presence>; typed: boolean; human: boolean }): boolean {
  if (input.typed) return true
  for (const connection of input.connections) if (personScreen(connection) && (input.human || connection.subscriptions.has(input.sessionId as never))) return true
  return false
}
