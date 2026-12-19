import { existsSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { mentionsPath } from "./one-tree"

/**
 * Overlap notes (docs/overlap.md): which shell and edit calls run right now, per repository root, for every session and sub-agent
 * of this daemon and every engine that reports its calls. A call that another one overlapped (in the same root, at the same time)
 * gets one line on its result, naming who ran what and which files changed meanwhile, and only when that can matter to what the
 * result shows. Two edits of the same file at once, or an edit of a file another actor changed after this one last read it, are
 * refused instead. Nothing runs while calls do not overlap: no timer, no scan, no process; `git status` runs only for an overlap.
 */

/** What a tracked call is: a command line, or an edit of known files. Any other tool is not tracked. */
export type OverlapKind = "shell" | "edit"

export type OverlapCall = {
  sessionId: string
  /** One of an engine's own sub-agents inside the session (Claude Code's `agent_id`). */
  agent?: string
  /** A command the user typed (`!command` in a terminal), not the model. */
  user?: boolean
  cwd: string
  /** `shell` or `edit`, or a tool name `kindOf` knows. */
  tool: string
  command?: string
  /** The files an edit writes, absolute or relative to `cwd`. */
  files?: readonly string[]
  /** Its engine reports every file the actor reads (`read`), so an edit from an old read stays refused until the file is read again. */
  reads?: boolean
}

export type OverlapNote = {
  /** The line the model reads under the result, and the terminal shows dim under the card. */
  line: string
  /** Who ran what, which files, where HEAD went: the card's detail when it is opened. */
  detail: string[]
}

export type OverlapHandle = {
  /** Set when the call must not run: the reason the model reads instead of a result. */
  refuse?: string
  /** The call finished; its output decides whether the overlap can show in it. */
  end(output?: string, ok?: boolean): Promise<OverlapNote | undefined>
}

type Deps = {
  /** `features.overlap_notes` (balanced and full). Off: nothing is tracked and nothing is said. */
  enabled(): boolean
  now(): number
  /** A session's title and parent, asked only when a note is written. */
  session(sessionId: string): { title?: string | undefined; parentId?: string | null | undefined } | undefined
  /** The tracked changes under a root, path to a signature; only asked when calls overlap. */
  dirty?(root: string): Promise<Map<string, string> | undefined>
  /** Where HEAD points under a root; read only when calls overlap. */
  head?(root: string): string | undefined
}

/** Native and Claude Code tool names, and the shells and editors other engines report. */
const SHELLS = new Set(["shell", "shell_session", "bash", "Bash", "exec_command", "command"])
const EDITS = new Set(["edit", "write", "apply_patch", "notebook_edit", "Edit", "Write", "MultiEdit", "NotebookEdit", "multi_edit"])

export function kindOf(tool: string): OverlapKind | undefined {
  return SHELLS.has(tool) ? "shell" : EDITS.has(tool) ? "edit" : undefined
}

const GIT_MOVES = /(^|[;&|(]\s*|\s)git\s+(?:-C\s+\S+\s+)?(commit|checkout|switch|rebase|stash|reset|merge|pull|cherry-pick|revert|am)\b/
const CHECKS = /(^|[;&|(]\s*|\s)((bun|npm|pnpm|yarn|deno)\s+(run\s+)?(test|build|typecheck|check|lint)\b|bun\s+test\b|tsc\b|jest\b|vitest\b|pytest\b|cargo\s+(test|build|check|clippy)\b|go\s+(test|build|vet)\b|make\b|gradle\w*\b|mvn\w*\b|dotnet\s+(test|build)\b|swift\s+(test|build)\b)/
const INSPECTS = /(^|[;&|(]\s*|\s)(git\s+(?:-C\s+\S+\s+)?(status|diff|log|show)\b|diff\b)/

/** What a command line does that an overlap can spoil: moves HEAD, checks (tests, builds), or shows the tree's changes. */
export function commandKind(command: string): "git" | "check" | "inspect" | "plain" {
  return GIT_MOVES.test(command) ? "git" : CHECKS.test(command) ? "check" : INSPECTS.test(command) ? "inspect" : "plain"
}

/** Calls remembered at once per actor as "seen" files, and writers per file; the oldest go first. */
const MAX_SEEN = 400
const MAX_ACTORS = 64
const MAX_WRITERS = 256
const MAX_ROOTS = 128
/** Overlapping calls one result names; more are counted. */
const MAX_OTHERS = 4
const MAX_FILES = 5
/** Linux stamps files from a clock that moves once per kernel tick (up to 10 ms): a file written now can carry a time a little before `Date.now()`. */
const FILE_CLOCK_LAG_MS = 10

type Actor = { sessionId: string; agent?: string | undefined; user?: boolean | undefined }
type Seen = Actor & { what: string; files: string[]; kind: OverlapKind; command: ReturnType<typeof commandKind> | undefined }
type Entry = Seen & { root: string; cwd: string; others: Seen[]; more: number; since?: Promise<Map<string, string> | undefined> | undefined; sinceAt?: number | undefined; head?: string | undefined; sharing: boolean }

const keyOf = (actor: Actor) => (actor.user ? `${actor.sessionId}!user` : actor.agent ? `${actor.sessionId}#${actor.agent}` : actor.sessionId)

/** The nearest directory with a `.git` entry (a worktree's file is a root of its own), else the folder itself. */
export function repositoryRoot(cwd: string): string {
  const start = path.resolve(cwd)
  for (let at = start; ; at = path.dirname(at)) {
    if (existsSync(path.join(at, ".git"))) return at
    if (path.dirname(at) === at) return start
  }
}

/** Where HEAD points under `root`: the branch and its commit, read from the files (no git process). */
export function readHead(root: string): string | undefined {
  try {
    const dotGit = path.join(root, ".git")
    const gitDir = statSync(dotGit).isFile() ? path.resolve(root, readFileSync(dotGit, "utf8").replace(/^gitdir:\s*/, "").trim()) : dotGit
    const head = readFileSync(path.join(gitDir, "HEAD"), "utf8").trim()
    const ref = /^ref:\s*(.+)$/.exec(head)?.[1]
    if (!ref) return head.slice(0, 12)
    const common = existsSync(path.join(gitDir, "commondir")) ? path.resolve(gitDir, readFileSync(path.join(gitDir, "commondir"), "utf8").trim()) : gitDir
    const branch = ref.replace(/^refs\/heads\//, "")
    for (const dir of [gitDir, common]) {
      const file = path.join(dir, ref)
      if (existsSync(file)) return `${branch} ${readFileSync(file, "utf8").trim().slice(0, 12)}`
    }
    const packed = existsSync(path.join(common, "packed-refs")) ? readFileSync(path.join(common, "packed-refs"), "utf8") : ""
    const line = packed.split("\n").find((entry) => entry.endsWith(` ${ref}`))
    return `${branch} ${line ? line.slice(0, 12) : "(no commit)"}`
  } catch {
    return undefined
  }
}

/** The tracked files with changes under `root` (`git status`, no lock taken), each with its state, size and time. */
export async function trackedChanges(root: string): Promise<Map<string, string> | undefined> {
  if (!existsSync(path.join(root, ".git"))) return undefined
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")))
    const child = Bun.spawn(["git", "-C", root, "status", "--porcelain=v1", "-z", "--untracked-files=no"], { stdout: "pipe", stderr: "ignore", stdin: "ignore", env: { ...env, GIT_OPTIONAL_LOCKS: "0" } })
    const text = await new Response(child.stdout).text()
    if ((await child.exited) !== 0) return undefined
    const changes = new Map<string, string>()
    const parts = text.split("\0")
    for (let at = 0; at < parts.length && changes.size < 2_000; at++) {
      const entry = parts[at]!
      if (entry.length < 4) continue
      const state = entry.slice(0, 2)
      const file = path.join(root, entry.slice(3))
      // A rename names its old path next: skipped.
      if (state.includes("R") || state.includes("C")) at++
      let stamp = "gone"
      try {
        const stat = statSync(file)
        stamp = `${stat.size}:${stat.mtimeMs}`
      } catch {}
      changes.set(file, `${state}:${stamp}`)
    }
    return changes
  } catch {
    return undefined
  }
}

const short = (text: string, max: number) => {
  const line = text.replace(/\s+/g, " ").trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

export function createRepoOverlap(deps: Deps) {
  const dirty = deps.dirty ?? trackedChanges
  const head = deps.head ?? readHead
  const roots = new Map<string, string>()
  const running = new Map<string, Set<Entry>>()
  /** The last actor that wrote each file, and when. */
  const writers = new Map<string, Actor & { at: number; what: string }>()
  /** When each actor last read or wrote each file. */
  const seen = new Map<string, Map<string, number>>()
  /** Running calls of each session that overlap another one now: its Agents strip row shows it. */
  const sharing = new Map<string, number>()
  const listeners = new Set<(sessionId: string) => void>()

  function rootOf(cwd: string) {
    const known = roots.get(cwd)
    if (known) return known
    if (roots.size >= MAX_ROOTS) roots.delete(roots.keys().next().value!)
    const root = repositoryRoot(cwd)
    roots.set(cwd, root)
    return root
  }

  function remember(actor: Actor, files: readonly string[], at: number) {
    const key = keyOf(actor)
    const own = seen.get(key) ?? new Map<string, number>()
    for (const file of files) {
      own.delete(file)
      own.set(file, at)
      if (own.size > MAX_SEEN) own.delete(own.keys().next().value!)
    }
    seen.delete(key)
    seen.set(key, own)
    if (seen.size > MAX_ACTORS) seen.delete(seen.keys().next().value!)
  }

  function share(entry: Entry, on: boolean) {
    if (entry.sharing === on) return
    entry.sharing = on
    const count = (sharing.get(entry.sessionId) ?? 0) + (on ? 1 : -1)
    if (count > 0) sharing.set(entry.sessionId, count)
    else sharing.delete(entry.sessionId)
    if (on ? count === 1 : count <= 0) for (const listen of listeners) listen(entry.sessionId)
  }

  /** How a result names another actor: the user, a call of its own, its sub-agent or parent, another session by title. */
  function who(other: Actor, self: Actor) {
    if (other.user) return "you, in a terminal,"
    if (other.sessionId === self.sessionId && other.agent === self.agent) return self.user ? "the agent of this session" : "another call of yours"
    const info = deps.session(other.sessionId)
    const title = info?.title?.trim() ? `«${short(info.title, 30)}»` : ""
    if (other.agent) return other.sessionId === self.sessionId ? `your sub-agent ${short(other.agent, 20)}` : `a sub-agent of ${title || "another session"}`
    if (info?.parentId && info.parentId === self.sessionId) return `your sub-agent ${title}`.trim()
    if (deps.session(self.sessionId)?.parentId === other.sessionId) return `your parent session ${title}`.trim()
    return title ? `session ${title}` : "another session"
  }

  function shown(files: Iterable<string>, cwd: string) {
    const list = [...files].map((file) => {
      const relative = path.relative(cwd, file)
      return relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? relative : file
    })
    return list.slice(0, MAX_FILES).join(", ") + (list.length > MAX_FILES ? ` and ${list.length - MAX_FILES} more` : "")
  }

  function noteOf(entry: Entry, changed: Set<string>, moved: { from: string; to: string } | undefined, output: string): OverlapNote | undefined {
    const self: Actor = entry
    const lead = entry.others.find((other) => other.command === "git") ?? entry.others.find((other) => other.kind === "edit" && other.files.some((file) => changed.has(file))) ?? entry.others[0]!
    const actor = `${who(lead, self)} ${lead.kind === "edit" ? `edited ${shown(lead.files, entry.cwd)}` : `ran ${lead.what}`}${entry.more + entry.others.length > 1 ? ` (and ${entry.more + entry.others.length - 1} more)` : ""}`
    const detail = [...entry.others.map((other) => `${who(other, self)}: ${other.kind === "edit" ? `edited ${shown(other.files, entry.cwd)}` : other.what}`), ...(entry.more ? [`and ${entry.more} more calls`] : []), ...(changed.size ? [`changed meanwhile: ${shown(changed, entry.cwd)}`] : []), ...(moved ? [`HEAD: ${moved.from} → ${moved.to}`] : [])]
    const note = (line: string): OverlapNote => ({ line: `[overlap] ${line}`, detail })
    // HEAD moved by someone else: a commit, checkout or rebase this call did not make.
    if (moved && (entry.command !== "git" || entry.others.some((other) => other.command === "git"))) return note(`HEAD moved during this call (${moved.from} → ${moved.to}) while ${actor} at the same time: check the branch and status before going on.`)
    if (!changed.size) return undefined
    const files = shown(changed, entry.cwd)
    // An edit's result is its own diff: another actor's files do not show in it (a race on its own file was refused before it ran).
    if (entry.kind === "edit") return undefined
    if (entry.command === "check") return note(`${actor} while this ran; ${files} changed meanwhile, so these results may mix both changes.`)
    const relative = (file: string) => path.relative(entry.cwd, file)
    const named = entry.command === "inspect" ? [...changed] : [...changed].filter((file) => mentionsPath(output, file) || mentionsPath(output, relative(file)))
    if (!named.length) return undefined
    return note(`${actor} at the same time; ${shown(named, entry.cwd)} changed meanwhile, and a change made by either may show in this result.`)
  }

  return {
    begin(call: OverlapCall): OverlapHandle | undefined {
      if (!deps.enabled()) return undefined
      const kind = kindOf(call.tool)
      if (!kind) return undefined
      const cwd = path.resolve(call.cwd)
      const root = rootOf(cwd)
      const files = kind === "edit" ? [...new Set((call.files ?? []).map((file) => path.resolve(cwd, file)))] : []
      const actor: Actor = { sessionId: call.sessionId, ...(call.agent ? { agent: call.agent } : {}), ...(call.user ? { user: true } : {}) }
      const key = keyOf(actor)
      const now = deps.now()
      const set = running.get(root)
      if (kind === "edit") {
        // Two writes of one file at once: the later one would overwrite the other's work without either seeing it.
        const racing = set ? [...set].find((other) => other.kind === "edit" && other.files.some((file) => files.includes(file))) : undefined
        if (racing) {
          const both = shown(racing.files.filter((file) => files.includes(file)), cwd)
          return { refuse: `[overlap] Not applied: ${who(racing, actor)} is editing ${both} right now. Wait for it, read ${both} again, then make your change on top of theirs.`, end: async () => undefined }
        }
        // A file another actor wrote after this one last read it: an edit from the old text would undo theirs.
        for (const file of files) {
          const writer = writers.get(file)
          const read = seen.get(key)?.get(file)
          if (!writer || keyOf(writer) === key || read === undefined || read >= writer.at) continue
          // An engine that does not report reads could never show it read the file again: it is told once.
          if (!call.reads) remember(actor, [file], now)
          const ago = now - writer.at < 60_000 ? "just now" : `${Math.round((now - writer.at) / 60_000)} min ago`
          return { refuse: `[overlap] Not applied: ${shown([file], cwd)} changed after you last read it (${who(writer, actor)} edited it ${ago}). Read it again and redo your change on the current text.`, end: async () => undefined }
        }
      }
      const command = kind === "shell" && call.command ? commandKind(call.command) : undefined
      const entry: Entry = { ...actor, kind, command, what: kind === "shell" ? `\`${short(call.command ?? call.tool, 60)}\`` : call.tool, files, root, cwd, others: [], more: 0, sharing: false }
      if (set?.size) {
        const group = [...set]
        const at = group.find((other) => other.head !== undefined)?.head ?? head(root)
        const holder = group.find((other) => other.since)
        const since = holder?.since ?? (kind === "shell" || group.some((other) => other.kind === "shell") ? dirty(root).catch(() => undefined) : undefined)
        // File times are wall-clock times, whatever clock the tracker is given.
        const sinceAt = holder?.sinceAt ?? Date.now()
        entry.head = at
        entry.since = since
        entry.sinceAt = sinceAt
        for (const other of group) {
          other.head ??= at
          other.since ??= since
          other.sinceAt ??= sinceAt
          const link = (to: Entry, from: Entry) => (to.others.length < MAX_OTHERS ? to.others.push({ sessionId: from.sessionId, agent: from.agent, user: from.user, what: from.what, files: from.files, kind: from.kind, command: from.command }) : to.more++)
          link(other, entry)
          link(entry, other)
          share(other, true)
        }
        share(entry, true)
      }
      running.set(root, (set ?? new Set()).add(entry))
      if (running.size > MAX_ROOTS) running.delete(running.keys().next().value!)
      let ended = false
      return {
        async end(output = "", ok = true) {
          if (ended) return undefined
          ended = true
          const live = running.get(root)
          live?.delete(entry)
          if (live && !live.size) running.delete(root)
          share(entry, false)
          // The others it overlapped stop sharing once nothing overlaps them any more.
          if (live?.size === 1) share([...live][0]!, false)
          const at = deps.now()
          if (kind === "edit" && ok) {
            remember(actor, files, at)
            for (const file of files) {
              writers.delete(file)
              writers.set(file, { ...actor, at, what: entry.what })
              if (writers.size > MAX_WRITERS) writers.delete(writers.keys().next().value!)
            }
          }
          if (!entry.others.length || !deps.enabled()) return undefined
          const disk = new Set<string>()
          if (entry.since) {
            const [before, after] = await Promise.all([entry.since, dirty(root).catch(() => undefined)])
            // Changed meanwhile: its state moved between the two looks, or it was written after the overlap began (the first look
            // runs a moment after that, and may already see a quick write).
            const written = (stamp: string | undefined) => Number(stamp?.split(":").at(-1)) >= (entry.sinceAt ?? Infinity) - FILE_CLOCK_LAG_MS
            if (before && after) for (const file of new Set([...before.keys(), ...after.keys()])) if (before.get(file) !== after.get(file) || written(after.get(file))) disk.add(file)
          }
          // An edit's own files are its own write: what else changed is told to the calls that read or check the tree.
          const changed = new Set<string>()
          for (const file of [...entry.others.flatMap((other) => other.files), ...disk]) if (!files.includes(file)) changed.add(file)
          const now = entry.head === undefined ? undefined : head(root)
          const moved = entry.head !== undefined && now !== undefined && now !== entry.head ? { from: entry.head, to: now } : undefined
          try {
            return noteOf(entry, changed, moved, output)
          } catch {
            return undefined
          }
        },
      }
    },
    /** Files an actor read: an edit of one another actor changes afterwards is refused until it reads it again. */
    read(call: OverlapRead) {
      if (!call.files.length || !deps.enabled()) return
      const cwd = path.resolve(call.cwd)
      remember(call, call.files.map((file) => path.resolve(cwd, file)), call.at ?? deps.now())
    },
    /** Whether a session has a call running right now that overlaps another one in its checkout. */
    sharing: (sessionId: string) => sharing.has(sessionId),
    /** Told when a session starts or stops sharing its checkout with another running call. */
    onSharing(listen: (sessionId: string) => void) {
      listeners.add(listen)
      return () => void listeners.delete(listen)
    },
    /** A deleted session is nobody's reader any more. */
    forget(sessionId: string) {
      for (const key of [...seen.keys()]) if (key === sessionId || key.startsWith(`${sessionId}#`) || key.startsWith(`${sessionId}!`)) seen.delete(key)
    },
  }
}

export type RepoOverlap = ReturnType<typeof createRepoOverlap>

/** Files an actor read; `at` when that was before the tracker loaded. */
export type OverlapRead = { sessionId: string; agent?: string; cwd: string; files: readonly string[]; at?: number }

/**
 * What engines and the daemon hold: the tracker loads with the first shell or edit call while the feature is on, so a daemon whose
 * calls never overlap, or that runs none, never evaluates this module.
 */
export type OverlapPort = {
  begin(call: OverlapCall): Promise<OverlapHandle | undefined>
  read(call: OverlapRead): void
  sharing(sessionId: string): boolean
}
