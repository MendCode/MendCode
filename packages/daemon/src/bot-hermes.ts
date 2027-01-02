import { redactSecrets, type BotActivityReport, type ExternalBotInfo } from "@mendcode/protocol"
import type { AcpAgentConfig } from "../../engine-acp/src/agents"
import { offerConnectorAgents, type ConnectorBot } from "./bot-connector-agents"
import { cloudGet, cloudLink, cloudWork, hermesRoot, inTurns, type CloudLink, type CloudWork } from "./bot-hermes-cloud"
import type { BotConnector } from "./bot-service"

/**
 * The Hermes Agent connector (experimental bots, docs/agents.md "Hermes bots"). Every Hermes profile is a bot: `bot.list` carries it
 * in `external` with its model and whether it has a chat running, and a chat with it is an ordinary MendCode session on the model
 * `acp:hermes-<profile>`, which the ACP engine runs as `hermes -p <profile> acp` (Hermes' own editor protocol, so the profile's memory,
 * skills and history are the ones its own app shows).
 *
 * Where Hermes is: `MENDCODE_HERMES_URL` (and `MENDCODE_HERMES_TOKEN` for its session token, `MENDCODE_HERMES_COMMAND` / `MENDCODE_HERMES_HOME`
 * for the program that serves a chat), else the headless `hermes serve` a desktop app runs on this machine, found in the
 * process list. That server keeps its token only in its own environment, which the same user may read; MendCode reads it per call and never
 * stores, logs or sends it anywhere but that loopback address. With no such server (the app works against a server elsewhere), a running
 * Hermes gateway or `MENDCODE_HERMES_HOME` alone gives the home folder, and the profiles and their sessions are read from it read-only
 * (`bot-hermes-disk.ts`). A refresh that fails keeps the last bots, marked stale. Loaded by the first `bot.list` with the flag on.
 *
 * When that Hermes is linked to the user's cloud account (`bot-hermes-cloud.ts`), the bots, what each one does and their chats come from
 * there, and a chat with one runs there and only there; the profiles of this machine that the account does not have follow as local bots.
 * Nothing asks the cloud on a timer of its own: a list asked for `fresh` does, and one merely drawn does once the last answer is old.
 */

export type HermesDeps = {
  env?: Readonly<Record<string, string | undefined>>
  fetch?: typeof fetch
  /** Runs a program with an argument array and answers its stdout ("" on any failure). */
  run?(argv: string[]): Promise<string>
  now?(): number
}

/** Where Hermes answers: its server (`url`), or, with `disk`, only its own folder (`home`) read in place. */
type Source = { url: string; token?: string; command: string; args: string[]; home?: string; app?: string; disk?: boolean }
type Profile = { name: string; path?: string; model?: string; display_name?: string; description?: string }

const SOURCE_TTL_MS = 30_000
const LIST_TTL_MS = 8_000
const TIMEOUT_MS = 4_000
/** A profile with a session Hermes calls active is working. */
const ACTIVE_SESSIONS = 50
/** The running sessions listed for one profile (the list shows fewer). */
const ACTIVITY_MAX = 8
/** The finished sessions listed for one profile, and how many of the root profile's newest are asked for. */
const RECENT_MAX = 30
/** Hermes' root profile: the one the user's own assistant lives in. */
const ROOT_PROFILE = "default"
const newest = (a: { activeAt?: number | undefined; startedAt?: number | undefined }, b: { activeAt?: number | undefined; startedAt?: number | undefined }) => (b.activeAt ?? b.startedAt ?? 0) - (a.activeAt ?? a.startedAt ?? 0)
const MESSAGES_DEFAULT = 40
const MESSAGES_MAX = 100
const MESSAGE_TEXT_MAX = 4000
const TOOL_TEXT_MAX = 200
const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,57}$/
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/
type HermesSession = { id?: string; profile?: string; profile_name?: string; is_active?: boolean; title?: string | null; preview?: string | null; source?: string | null; started_at?: number | null; last_active?: number | null; last_activity_at?: number | null }
type HermesMessage = { role?: string; content?: unknown; tool_name?: string | null; timestamp?: number | null }
/** One readable line of a title: redacted first, cut afterwards. */
const lineOf = (text: string) => redactSecrets(text).text.replace(/\s+/g, " ").trim().slice(0, 200)
/** Hermes keeps times in seconds with a fraction. */
const millis = (seconds: number | null | undefined) => typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : undefined
/** The options the program takes before its command (`--profile default serve`). */
const PROFILE_OPTION = "(?: (?:--profile|-p)[ =]\\S+)?"
const SERVE = new RegExp(`^(.*?) -m hermes_cli\\.main${PROFILE_OPTION} serve\\b`)
/** Hermes' gateway (its chat platforms and schedules): it runs where the profiles live even when no `serve` does. */
const GATEWAY = new RegExp(`^(.*?) -m hermes_cli\\.main${PROFILE_OPTION} gateway\\b`)
/** A list that is only drawn asks the cloud again when the last answer is this old, or this long after one that failed. */
const CLOUD_TTL_MS = 5 * 60_000
const CLOUD_RETRY_MS = 60_000
/** A `fresh` list takes an answer this new as it is. */
const CLOUD_FRESH_MS = 3_000
/** Every bot's own chats are read once, then only those of the bots that work (or just stopped); all of them again after this long. */
const CLOUD_SWEEP_MS = 60 * 60_000
/** The chats read for one cloud bot, and how many bots are asked at a time. */
const CLOUD_CHATS = 10
const CLOUD_WIDTH = 4
/** The first list waits this long for the cloud, then answers without it (`pending`). */
const CLOUD_PATIENCE_MS = 1_500
/** What a chat with a cloud bot waits for the cloud (seconds); Hermes' own default is short for a server under load. */
const CLOUD_CHAT_TIMEOUT_S = "30"

async function defaultRun(argv: string[]): Promise<string> {
  try {
    const proc = Bun.spawn(argv, { stdout: "pipe", stderr: "ignore", stdin: "ignore" })
    const text = await new Response(proc.stdout).text()
    await proc.exited
    return text
  } catch {
    return ""
  }
}

/**
 * The `hermes serve` the user's app runs: its address, token and the program that starts a chat. Without one (the app works against a
 * server elsewhere, or only the gateway runs), a running Hermes gateway gives the program and the home folder, read from disk.
 * Undefined when neither runs.
 */
async function detectServe(run: (argv: string[]) => Promise<string>, home: string | undefined): Promise<Source | undefined> {
  const processes = (await run(["ps", "-axo", "pid=,command="])).split("\n")
  const served = await detectRunning(run, processes)
  if (served) return served
  for (const line of processes) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line)
    const program = match ? GATEWAY.exec(match[2]!) : null
    // A wrapper that starts the gateway (`python -m <logger> -- python -m hermes_cli.main gateway`) is not the program itself.
    if (!match || !program || / -m /.test(program[1]!)) continue
    const folder = /\bHERMES_HOME=(\S+)/.exec(await run(["ps", "eww", "-p", match[1]!]))?.[1] ?? (home ? `${home}/.hermes` : undefined)
    if (folder) return { url: "", command: program[1]!, args: ["-m", "hermes_cli.main"], home: folder, disk: true }
  }
  return undefined
}

async function detectRunning(run: (argv: string[]) => Promise<string>, processes: readonly string[]): Promise<Source | undefined> {
  for (const line of processes) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line)
    const program = match ? SERVE.exec(match[2]!) : null
    if (!match || !program) continue
    const pid = match[1]!
    const port = /n(?:127\.0\.0\.1|\[::1\]|localhost):(\d+)/.exec(await run(["lsof", "-nP", "-a", "-p", pid, "-iTCP", "-sTCP:LISTEN", "-Fn"]))?.[1]
    if (!port) continue
    const environment = await run(["ps", "eww", "-p", pid])
    const token = /HERMES_DASHBOARD_SESSION_TOKEN=(\S+)/.exec(environment)?.[1]
    const home = /\bHERMES_HOME=(\S+)/.exec(environment)?.[1]
    // The desktop app that started it, when one did: the `.app` bundle of its parent process ("Open in <app>").
    const parent = (await run(["ps", "-o", "ppid=", "-p", pid])).trim()
    const app = /^\d+$/.test(parent) ? /\/([^/]+)\.app\//.exec(await run(["ps", "-o", "command=", "-p", parent]))?.[1] : undefined
    return { url: `http://127.0.0.1:${port}`, ...(token ? { token } : {}), command: program[1]!, args: ["-m", "hermes_cli.main"], ...(home ? { home } : {}), ...(app ? { app } : {}) }
  }
  return undefined
}

/** The profile an agent the user set up by hand chats with: `hermes -p <profile> acp`, run here or at the end of an `ssh` or `docker exec`. */
export function profileOfAgent({ command, args = [] }: Pick<AcpAgentConfig, "command" | "args">): string | undefined {
  const words = [command, ...args].flatMap((part) => part.trim().split(/\s+/))
  const at = words.findIndex((word) => word === "hermes" || word.endsWith("/hermes"))
  const rest = at < 0 ? [] : words.slice(at + 1)
  const flag = rest.findIndex((word) => word === "-p" || word === "--profile")
  const profile = flag < 0 ? undefined : rest[flag + 1]
  return profile && PROFILE_NAME.test(profile) && rest.includes("acp", flag + 2) ? profile : undefined
}

/** It runs its Hermes at the end of an `ssh`, or inside a container. */
const elsewhere = ({ command, args = [] }: Pick<AcpAgentConfig, "command" | "args">) => {
  const words = [command, ...args].flatMap((part) => part.trim().split(/\s+/))
  return words.slice(0, words.findIndex((word) => word === "hermes" || word.endsWith("/hermes"))).some((word) => /(?:^|\/)(?:ssh|docker|podman|kubectl)$/.test(word))
}

export function hermesConnector({ env = process.env, fetch: request = globalThis.fetch, run = defaultRun, now = Date.now, agents }: HermesDeps & { dir?: string; agents?(): Readonly<Record<string, AcpAgentConfig>> } = {}): BotConnector {
  let source: { at: number; value: Source | undefined } | undefined
  let listed: { at: number; bots: ExternalBotInfo[] } | undefined

  async function resolve(): Promise<Source | undefined> {
    if (source && now() - source.at < SOURCE_TTL_MS) return source.value
    const url = env.MENDCODE_HERMES_URL?.trim()
    const home = env.MENDCODE_HERMES_HOME?.trim()
    const command = env.MENDCODE_HERMES_COMMAND?.trim() || "hermes"
    // A home without an address is read from disk, unless the app's own server runs on this machine (it knows more: what runs now).
    const value: Source | undefined = url
      ? { url: url.replace(/\/+$/, ""), ...(env.MENDCODE_HERMES_TOKEN ? { token: env.MENDCODE_HERMES_TOKEN } : {}), command, args: [], ...(home ? { home } : {}) }
      : home
        ? (await detectServe(run, env.HOME).then((found) => found && !found.disk ? found : undefined)) ?? { url: "", command, args: [], home, disk: true }
        : await detectServe(run, env.HOME)
    source = { at: now(), value }
    return value
  }

  async function get<T>(from: Source, path: string): Promise<T> {
    const headers = from.token ? { "X-Hermes-Session-Token": from.token } : undefined
    let response: Response
    try {
      response = await request(`${from.url}${path}`, { ...(headers ? { headers } : {}), signal: AbortSignal.timeout(TIMEOUT_MS) })
    } catch {
      source = undefined
      throw new Error(`[HERMES]: Hermes does not answer at ${from.url}; start its app, or set MENDCODE_HERMES_URL`)
    }
    if (response.status === 401 || response.status === 403) {
      source = undefined
      throw new Error(`[HERMES]: Hermes at ${from.url} refused the session token (${response.status}); restart its app, or set MENDCODE_HERMES_TOKEN`)
    }
    if (!response.ok) throw new Error(`[HERMES]: Hermes answered ${response.status} to ${path}`)
    return (await response.json()) as T
  }

  /** The profiles and their newest sessions, from Hermes' server or, with a disk source, from its folder. */
  async function readHermes(from: Source): Promise<{ profiles: Profile[]; sessions: HermesSession[] }> {
    if (from.disk && from.home) {
      const disk = await import("./bot-hermes-disk")
      const profiles = disk.diskProfiles(from.home)
      return { profiles, sessions: disk.diskSessions(from.home, profiles.map((profile) => profile.name), RECENT_MAX, now() / 1000) }
    }
    // Both requests go out together; the sessions only give the working mark and what each profile is doing, so a failure of theirs costs only that.
    // The root profile (the user's own assistant) is asked for its own newest sessions too: across all profiles, other bots' runs push its chats out of the newest 50.
    const listOf = (query: string) => get<{ sessions?: HermesSession[] }>(from, `/api/profiles/sessions?${query}`).then((report) => report.sessions ?? []).catch(() => [] as HermesSession[])
    const activeRequest = Promise.all([listOf(`limit=${ACTIVE_SESSIONS}`), listOf(`profile=${ROOT_PROFILE}&limit=${RECENT_MAX}`)])
      .then(([all, root]) => [...all, ...root.filter((session) => !all.some((known) => known.id !== undefined && known.id === session.id))])
    const profiles = (await get<{ profiles?: Profile[] }>(from, "/api/profiles")).profiles ?? []
    return { profiles, sessions: await activeRequest }
  }

  type Seen = { activity: NonNullable<ExternalBotInfo["activity"]>; recent: NonNullable<ExternalBotInfo["recent"]> }
  /** Sessions as rows, the running ones apart, newest first. */
  function rowsOf(sessions: readonly HermesSession[]): Seen {
    const seen: Seen = { activity: [], recent: [] }
    for (const session of sessions) {
      if (typeof session.id !== "string" || !SESSION_ID.test(session.id)) continue
      // A session with no title of its own reads as what it was asked first, never as a blank row.
      // What it was asked can hold a credential: the row is redacted first, as the messages of the chat are, and cut afterwards.
      const title = lineOf(session.title || session.preview || "")
      const startedAt = millis(session.started_at)
      const activeAt = millis(session.last_active ?? session.last_activity_at)
      ;(session.is_active === true ? seen.activity : seen.recent).push({ id: session.id, ...(title ? { title } : {}), ...(typeof session.source === "string" && session.source ? { source: session.source.slice(0, 64) } : {}), ...(startedAt !== undefined ? { startedAt } : {}), ...(activeAt !== undefined ? { activeAt } : {}) })
    }
    seen.activity.sort(newest)
    seen.recent.sort(newest)
    return seen
  }

  type Program = { command: string; args: string[]; home?: string; app?: string }
  type Listed = { bots: ExternalBotInfo[]; agents: Record<string, AcpAgentConfig>; described: Record<string, ConnectorBot> }
  const none = (): Listed => ({ bots: [], agents: {}, described: {} })

  /** One bot and the agent that chats with it. `where` is told only when the account and this machine both have a say. */
  function addBot(into: Listed, profile: Profile, program: Program, state: { working: boolean; seen?: Seen | undefined; doing?: ExternalBotInfo["doing"] }, where?: "cloud" | "local") {
    const agent = `hermes-${profile.name}`
    const root = profile.name === ROOT_PROFILE
    into.agents[agent] = {
      command: program.command,
      args: [...program.args, ...(root ? [] : ["-p", profile.name]), "acp"],
      ...(program.home || where === "cloud" ? { env: {
        ...(program.home ? { HERMES_HOME: program.home } : {}),
        // A cloud bot never falls back to the old copy of it on this disk: that one has no office and nobody there would see the chat.
        ...(where === "cloud" ? { HERMES_ACP_CLOUD_TIMEOUT: CLOUD_CHAT_TIMEOUT_S, ...(root ? {} : { HERMES_ACP_CLOUD_PROFILE: profile.name }) } : {}),
      } } : {}),
    }
    const name = (profile.display_name || profile.name).slice(0, 100)
    const model = profile.model ? { model: profile.model.slice(0, 100) } : {}
    into.described[agent] = { name, origin: "hermes", ...model }
    const { activity = [], recent = [] } = state.seen ?? {}
    into.bots.push({
      origin: "hermes",
      id: profile.name,
      name,
      ...(profile.description ? { description: profile.description.slice(0, 300) } : {}),
      identity: { origin: "hermes" },
      state: state.working ? "working" : "idle",
      ...model,
      chat: `acp:${agent}`,
      ...(program.app ? { app: program.app } : {}),
      ...(where ? { place: where } : {}),
      ...(state.doing ? { doing: state.doing } : {}),
      ...(activity.length ? { activity: activity.slice(0, ACTIVITY_MAX) } : {}),
      ...(recent.length ? { recent: recent.slice(0, RECENT_MAX) } : {}),
    })
  }
  const named = (profiles: readonly Profile[] | undefined) => (profiles ?? []).filter((profile) => PROFILE_NAME.test(profile.name ?? ""))

  /** The last answer of the cloud account: kept whole, so a list drawn between two answers costs no request. */
  let cloud: { link: string; at: number; failed?: string; profiles: Profile[]; work: Map<string, CloudWork>; chats: Map<string, HermesSession[]>; office: boolean; sweptAt: number } | undefined
  /** The account a link is for: another one can live on the same server, with a token of its own. */
  const accountOf = (link: CloudLink) => `${link.url}\n${link.token}`
  const cloudDue = () => !cloud || now() - cloud.at >= (cloud.failed ? CLOUD_RETRY_MS : CLOUD_TTL_MS)
  let sweeping: Promise<void> | undefined
  let sweepingOf: string | undefined
  /** An answer of the cloud is on its way. */
  let waitingForCloud = false

  async function readChats(link: CloudLink, names: readonly string[], chats: Map<string, HermesSession[]>) {
    // A bot whose chats could not be read keeps the ones known: its state does not depend on them.
    await inTurns(names, CLOUD_WIDTH, async (name) => {
      const answer = await cloudGet<{ sessions?: HermesSession[] }>(request, link, `/api/sessions?profile=${encodeURIComponent(name)}&order=recent&min_messages=1&limit=${CLOUD_CHATS}`).catch(() => undefined)
      if (Array.isArray(answer?.sessions)) chats.set(name, answer.sessions)
    })
  }

  /** Asks the account for its bots, who works, and the chats of those that work or just stopped; the other bots' chats follow in the background. */
  async function readCloud(link: CloudLink, only?: string) {
    const account = accountOf(link)
    const last = cloud?.link === account ? cloud : undefined
    const [answer, work] = await Promise.all([cloudGet<{ profiles?: Profile[] }>(request, link, "/api/profiles?lazy_skills=1"), cloudWork(request, link)])
    const profiles = named(answer.profiles)
    const chats = last?.chats ?? new Map<string, HermesSession[]>()
    const names = profiles.map((profile) => profile.name)
    const sweepDue = !last || now() - last.sweptAt >= CLOUD_SWEEP_MS
    const first = names.filter((name) => !work || work.has(name) || last?.work.has(name) || name === ROOT_PROFILE || name === only)
    await readChats(link, first, chats)
    cloud = { link: account, at: now(), profiles, work: work ?? new Map(), chats, office: work !== undefined, sweptAt: sweepDue ? now() : last.sweptAt }
    const rest = sweepDue ? names.filter((name) => !first.includes(name)) : []
    if (!rest.length || sweeping && sweepingOf === account) return
    sweepingOf = account
    const sweep: Promise<void> = readChats(link, rest, chats).then(() => { if (cloud?.link === account) compose() }).finally(() => { if (sweeping === sweep) sweeping = undefined })
    sweeping = sweep
  }

  let local: Listed = none()
  let program: Program | undefined
  let linked = false

  /** The list as it stands: the account's bots, then this machine's that the account does not have. */
  function compose(): ExternalBotInfo[] {
    const all = none()
    if (linked && cloud && program) {
      for (const profile of cloud.profiles) {
        const sessions = cloud.chats.get(profile.name) ?? []
        const work = cloud.work.get(profile.name)
        // A delegation can wait in the board without a worker. It can also mask a live chat.
        const delegated = work?.reason === "delegated"
        const working = !cloud.office || delegated ? sessions.some((session) => session.is_active === true) : work !== undefined
        // The office says who works; a chat that moved a moment ago is not a running one when its bot is at rest.
        const seen = rowsOf(working ? sessions : sessions.map((session) => ({ ...session, is_active: false })))
        const current = delegated ? undefined : work
        const title = current?.title ? lineOf(current.title) : undefined
        addBot(all, profile, program, { working, seen, ...(working && (title || current?.since) ? { doing: { ...(title ? { title } : {}), ...(current?.since ? { since: current.since } : {}) } } : {}) }, "cloud")
      }
      if (cloud.failed) all.bots = all.bots.map(offline)
    }
    const known = new Set(all.bots.map((bot) => bot.id))
    // Linked, with no answer yet from the account: whether a profile here is a bot of the account is not known, so none claims to be idle.
    const unsure = linked && !cloud
    for (const bot of local.bots) {
      if (known.has(bot.id)) continue
      all.bots.push(unsure ? offline(bot) : linked ? { ...bot, place: "local" } : bot)
      const agent = `hermes-${bot.id}`
      all.agents[agent] = local.agents[agent]!
      all.described[agent] = local.described[agent]!
    }
    offerConnectorAgents("hermes-", all.agents, all.described)
    listed = { at: now(), bots: all.bots }
    return all.bots
  }

  /** A bot whose app does not answer: what it does now is not known, so it says neither working nor what on. */
  const offline = ({ activity: _activity, doing: _doing, ...bot }: ExternalBotInfo): ExternalBotInfo => ({ ...bot, state: "idle", stale: true })

  /** One discovery at a time: the process scan and the two requests to Hermes cost about half a second together, the cloud seconds. */
  let running: Promise<ExternalBotInfo[]> | undefined
  /** What the one running asks for: a plain one may leave the cloud alone, and one for a bot reads only that bot's chats besides. */
  let asked: { fresh: boolean; bot?: string | undefined } = { fresh: false }
  /** Why the last background discovery failed, told once to the next `list()` so the problem still reaches the report. */
  let failure: unknown

  async function discover(fresh: boolean, only?: string): Promise<ExternalBotInfo[]> {
      const from = await resolve()
      // An address the user set is the Hermes they want; only a Hermes found on this machine, or its folder, follows the machine's link.
      const root = env.MENDCODE_HERMES_URL?.trim() ? undefined : hermesRoot(from?.home ?? `${env.HOME ?? ""}/.hermes`)
      const link = root ? await cloudLink(root) : undefined
      linked = link !== undefined
      if (!from && !link) {
        cloud = undefined
        // Hermes was found before and is gone now (its app quit, or moved elsewhere): its bots stay, marked stale, so their chats still open.
        if (listed?.bots.length) return keepStale()
        local = none()
        return compose()
      }
      program = { command: from?.command ?? (env.MENDCODE_HERMES_COMMAND?.trim() || "hermes"), args: from?.args ?? [], ...(from?.home || root ? { home: from?.home ?? root! } : {}), ...(from?.app ? { app: from.app } : {}) }
      const reads: Promise<unknown>[] = []
      if (from) reads.push(readHermes(from).then(({ profiles, sessions }) => {
        const found = none()
        // Hermes' own rule for "active now" is on its sessions: a profile with one works, and its newest ones say on what.
        for (const profile of named(profiles)) {
          const own = sessions.filter((session) => (session.profile ?? session.profile_name ?? "") === profile.name)
          addBot(found, profile, program!, { working: own.some((session) => session.is_active === true), seen: rowsOf(own) })
        }
        local = found
      }).catch((error: unknown) => { if (!link) throw error }))
      const due = link && (fresh || cloud?.link !== accountOf(link) || cloudDue())
      let failed: unknown
      if (due) {
        waitingForCloud = true
        reads.push(readCloud(link, only).catch((error: unknown) => {
          failed = error
          // What another account said is not this one's: nothing of it stays.
          if (cloud) cloud = cloud.link !== accountOf(link) ? undefined : { ...cloud, at: now(), failed: error instanceof Error ? error.message : String(error) }
        }).finally(() => { waitingForCloud = false }))
      }
      await Promise.all(reads)
      cloudProblem = failed === undefined ? (linked ? cloud?.failed : undefined) : failed instanceof Error ? failed.message : String(failed)
      const bots = compose()
      if (!bots.length && failed !== undefined) { listed = undefined; throw failed }
      return bots
  }
  /** Why the cloud account's bots show as offline, for the report's `problems`. */
  let cloudProblem: string | undefined

  const refresh = (fresh = false, only?: string) => {
    if (running) return running
    asked = { fresh, bot: only }
    return running = discover(fresh, only).finally(() => { running = undefined })
  }
  const background = () => { refresh().catch((error) => { if (listed?.bots.length) keepStale(); else { listed = undefined; failure = error } }) }

  /**
   * The last bots Hermes gave, kept when a refresh fails or Hermes is no longer found: marked stale, idle and without the running sessions
   * (those can no longer be known), and their chat agents stay offered so a chat with them still opens. The next refresh replaces them.
   */
  function keepStale(): ExternalBotInfo[] {
    const bots = (listed?.bots ?? []).map(offline)
    listed = { at: now(), bots }
    return bots
  }

  return {
    id: "hermes",
    /**
     * The newest messages of one of a profile's own Hermes sessions, oldest first, to read: what it was asked, what it answered and
     * which tools it ran. Read from Hermes when asked for and never kept; nothing is written to Hermes.
     */
    async session({ bot, session, limit = MESSAGES_DEFAULT }) {
      if (!PROFILE_NAME.test(bot) || !SESSION_ID.test(session)) throw new Error("[HERMES]: that is not a Hermes session")
      const from = await resolve()
      const asked = Math.max(1, Math.min(MESSAGES_MAX, Math.floor(limit)))
      const path = `/api/sessions/${encodeURIComponent(session)}/messages?profile=${encodeURIComponent(bot)}&limit=${asked}&order=latest`
      // A cloud bot's chats are in the account, whatever an old copy on this disk holds.
      const link = linked && cloud?.profiles.some((profile) => profile.name === bot) && program?.home ? await cloudLink(program.home) : undefined
      if (!from && !link) throw new Error("[HERMES]: Hermes is not running; start its app, or set MENDCODE_HERMES_URL")
      const report: { messages?: HermesMessage[] } = link ? await cloudGet(request, link, path) : from!.disk && from!.home
        ? { messages: (await import("./bot-hermes-disk")).diskMessages(from!.home, bot, session, asked) }
        : await get<{ messages?: HermesMessage[] }>(from!, path)
      const messages: BotActivityReport["messages"] = []
      for (const message of report.messages ?? []) {
        const role = message.role === "user" || message.role === "assistant" || message.role === "tool" ? message.role : undefined
        const text = typeof message.content === "string" ? message.content.trim() : ""
        if (!role || (!text && role !== "tool")) continue
        const at = millis(message.timestamp)
        // A tool's result is its name and a short start of what it answered; a message is kept up to a readable length.
        messages.push({ role, text: text.slice(0, role === "tool" ? TOOL_TEXT_MAX : MESSAGE_TEXT_MAX), ...(role === "tool" && typeof message.tool_name === "string" && message.tool_name ? { tool: message.tool_name.slice(0, 100) } : {}), ...(at !== undefined ? { at } : {}) })
      }
      return { messages, more: (report.messages ?? []).length >= asked }
    },
    /** The cloud's answer, or the rest of its bots' chats, is still on its way: a `fresh` list waits for it. */
    pending: () => waitingForCloud || sweeping !== undefined || (running !== undefined && linked && cloudDue()),
    problem: () => cloudProblem,
    /**
     * Never makes the caller wait for Hermes once it has answered before: the last answer is returned at once and, when it is older
     * than `LIST_TTL_MS`, one discovery runs in the background for the next list (which asks the cloud only when its answer is old).
     * Only the first list (nothing known yet) waits, and not long for the cloud. `fresh` waits for what is true now.
     */
    list: async (input = {}) => withOwnAgents(await list(input)),
  }

  /** Each bot with the agents the user set up to reach it, so a chat made through one is the bot's chat and not a plain one. */
  function withOwnAgents(bots: ExternalBotInfo[]): ExternalBotInfo[] {
    const also = new Map<string, Array<{ model: string; reaches(bot: ExternalBotInfo): boolean }>>()
    for (const [name, agent] of Object.entries(agents?.() ?? {})) {
      const profile = profileOfAgent(agent)
      if (!profile) continue
      const home = agent.env?.HERMES_HOME
      // The same name is not the same bot: one run on another machine is not this computer's, nor is one of another Hermes folder.
      const reaches = elsewhere(agent)
        ? (bot: ExternalBotInfo) => bot.place === "cloud" || Boolean(env.MENDCODE_HERMES_URL?.trim())
        : () => !home || !program?.home || hermesRoot(home) === hermesRoot(program.home)
      also.set(profile, [...(also.get(profile) ?? []), { model: `acp:${name}`, reaches }])
    }
    return also.size ? bots.map((bot) => {
      const models = (also.get(bot.id) ?? []).filter((agent) => agent.model !== bot.chat && agent.reaches(bot)).map((agent) => agent.model).slice(0, 20)
      return models.length ? { ...bot, also: models } : bot
    }) : bots
  }

  async function list({ fresh = false, bot }: { fresh?: boolean | undefined; bot?: string | undefined } = {}): Promise<ExternalBotInfo[]> {
    if (fresh) {
      // One already on its way that asks for the same is the fresh one; any other is waited for and then asked again. Right after it, the
      // chats still being read complete it.
      while (running) {
        if (asked.fresh && (!bot || asked.bot === bot)) return running
        await running.catch(() => undefined)
      }
      if (cloud && !cloud.failed && linked && !bot && now() - cloud.at < (sweeping ? CLOUD_RETRY_MS : CLOUD_FRESH_MS)) { await sweeping; return listed?.bots ?? compose() }
      return refresh(true, bot).catch((error) => { if (listed?.bots.length) return keepStale(); throw error })
    }
    if (listed) {
      // A refresh that fails keeps what was known (stale); with nothing known, the next list reports why.
      if (now() - listed.at >= LIST_TTL_MS && !running) background()
      return listed.bots
    }
    if (failure !== undefined) {
      const error = failure
      failure = undefined
      throw error
    }
    const first = refresh()
    return Promise.race([first, Bun.sleep(CLOUD_PATIENCE_MS).then(() => waitingForCloud ? [] : first)])
  }
}
