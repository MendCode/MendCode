import type { BotActivityReport, BotInfo, BotListReport, BotProject, BotSchedule, ExternalBotInfo } from "@mendcode/protocol"

import { shownState, type ShownState } from "./view/bot-state-mark"

/** One bot as `bot list` and `bot show` print it: a MendCode bot, or one another app reaches MendCode through (Hermes). */
export type BotView = {
  name: string
  displayName?: string | undefined
  /** The team it is listed under. */
  team?: string
  /** `mendcode`, the connector id of the app the bot lives in, or where one kept as a file here says it came from. */
  origin: string
  /** It is an agent file of this computer: its chats run as that agent, whatever its `origin` says. */
  own?: true
  /** `offline`: its app did not answer, so what it does now is not known. */
  state: ShownState
  /** A bot of another app: its id there, and the model its chats here run on. */
  id?: string
  chat?: string
  place?: "cloud" | "local"
  /** What it is on, in its app's own words. */
  doing?: { title?: string | undefined; since?: number | undefined }
  /** Its chats in its own app, the running ones first. */
  chats: Array<{ id: string; title?: string | undefined; source?: string | undefined; at?: number | undefined; running: boolean }>
  description?: string
  model?: string
  permission?: string
  projects: BotProject[]
  schedules: BotSchedule[]
}

const clean = (text: string) => text.replace(/[\x00-\x1f\x7f-\x9f]/g, " ")
const STATE_WORDS: Record<ShownState, string> = { working: "working", waiting: "waiting for you", idle: "idle", problem: "problem", offline: "offline" }

function ownView(bot: BotInfo): BotView {
  return { name: bot.name, displayName: bot.identity.displayName, ...(bot.identity.team ? { team: bot.identity.team } : {}), origin: bot.identity.origin, own: true, state: bot.state, ...(bot.description ? { description: bot.description } : {}), ...(bot.model ? { model: bot.model } : {}), ...(bot.permission ? { permission: bot.permission } : {}), projects: bot.projects, schedules: bot.schedules ?? [], chats: [] }
}

function externalView(bot: ExternalBotInfo): BotView {
  const row = (running: boolean) => (chat: NonNullable<ExternalBotInfo["activity"]>[number]) => ({ id: chat.id, title: chat.title, source: chat.source, at: chat.activeAt ?? chat.startedAt, running })
  const doing = bot.doing ?? (bot.activity?.[0] ? { title: bot.activity[0].title, since: bot.activity[0].startedAt } : undefined)
  return { name: bot.name, origin: bot.origin, id: bot.id, ...(bot.chat ? { chat: bot.chat } : {}), ...(bot.place ? { place: bot.place } : {}), ...(doing ? { doing } : {}), chats: [...(bot.activity ?? []).map(row(true)), ...(bot.recent ?? []).map(row(false))], state: shownState(bot), ...(bot.description ? { description: bot.description } : {}), ...(bot.model ? { model: bot.model } : {}), projects: bot.projects ?? [], schedules: [] }
}

export function botViews(report: BotListReport): BotView[] {
  return [...report.bots.map(ownView), ...report.external.map(externalView)]
}

/** Compared without case or accents: `Zoé` is found as `zoe`. */
const plainName = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()

/**
 * Every bot `name` may mean. What names one bot goes first: the name of an agent file, or an app's id (a MendCode bot before an app's, the
 * cloud's before a local one). Then the name it shows and then the first word of that, which several may share: all of them are given.
 */
export function resolveBot(report: BotListReport, name: string): BotView[] {
  const wanted = plainName(name)
  const views = botViews(report)
  const canonical = views.find((bot) => plainName(bot.own ? bot.name : bot.id ?? bot.name) === wanted)
  if (canonical) return [canonical]
  const shown = views.filter((bot) => plainName(bot.displayName ?? bot.name) === wanted)
  return shown.length ? shown : views.filter((bot) => plainName(bot.displayName ?? bot.name).split(/\s+/)[0] === wanted)
}

/** The bot `name` means, when it means only one. */
export function findBot(report: BotListReport, name: string): BotView | undefined {
  const found = resolveBot(report, name)
  return found.length === 1 ? found[0] : undefined
}

function span(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`
  return `${Math.floor(seconds / 86_400)}d`
}
export const ago = (at: number, now: number) => `${span(now - at)} ago`

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`

function counts(bot: BotView) {
  const sessions = bot.projects.flatMap((project) => project.sessions)
  return {
    chats: sessions.length,
    running: sessions.filter((session) => session.status === "running").length,
    waiting: sessions.filter((session) => session.status.startsWith("waiting_")).length,
    newest: Math.max(0, ...sessions.map((session) => session.updatedAt)),
  }
}

const ORDER: Record<ShownState, number> = { working: 0, waiting: 1, problem: 2, idle: 3, offline: 3 }
const origin = (bot: BotView) => `from ${clean(bot.origin)}${bot.place ? ` (${bot.place})` : ""}`
const doingText = (bot: BotView, now: number) => bot.state === "working" && bot.doing ? [clean(bot.doing.title?.trim() || "a chat") + (bot.doing.since !== undefined ? ` (for ${span(now - bot.doing.since)})` : "")] : []

/** One line per bot, the ones at work first: its state and what on, how many chats and in how many folders, how many run or wait, its model and schedules. */
export function botListText(report: BotListReport, now: number): string {
  const bots = botViews(report).sort((a, b) => ORDER[a.state] - ORDER[b.state])
  const lines: string[] = []
  if (!bots.length) lines.push("No bots. Make one with /bot new in the terminal.")
  const width = Math.min(24, Math.max(0, ...bots.map((bot) => bot.name.length)))
  for (const bot of bots) {
    const { chats, running, waiting, newest } = counts(bot)
    const parts = [
      ...doingText(bot, now),
      // The chats here; the ones an app's bot has there are in `bot show`, so none here is not "no chats".
      ...(bot.origin !== "mendcode" && !chats ? [] : [`${plural(chats, "chat")}${bot.projects.length > 1 ? ` in ${bot.projects.length} folders` : ""}`]),
      ...(running ? [`${running} running`] : []),
      ...(waiting ? [`${waiting} waiting for you`] : []),
      ...(newest || bot.chats[0]?.at ? [`last ${ago(Math.max(newest, ...bot.chats.map((chat) => chat.at ?? 0)), now)}`] : []),
      ...(bot.model ? [clean(bot.model)] : []),
      ...(bot.team ? [`team ${clean(bot.team)}`] : []),
      ...(bot.schedules.length ? [plural(bot.schedules.length, "schedule")] : []),
      ...(bot.origin !== "mendcode" ? [origin(bot)] : []),
    ]
    lines.push(`${clean(bot.displayName ?? bot.name).padEnd(width)}  ${STATE_WORDS[bot.state].padEnd(15)}  ${parts.join(" · ")}`)
  }
  for (const problem of report.problems) lines.push(`problem: ${clean(problem.file)}: ${clean(problem.message)}`)
  return lines.join("\n") + "\n"
}

/** One bot: what it runs on, then each folder with its chats (newest first) and the bot's schedules. */
export function botShowText(bot: BotView, now: number): string {
  const head = [STATE_WORDS[bot.state], ...doingText(bot, now), ...(bot.model ? [clean(bot.model)] : []), ...(bot.permission ? [`permission ${bot.permission}`] : []), ...(bot.team ? [`team ${clean(bot.team)}`] : []), ...(bot.origin !== "mendcode" ? [origin(bot)] : [])]
  const lines = [`${clean(bot.displayName ?? bot.name)}  ${head.join(" · ")}`, ...(bot.displayName ? [`  identifier: ${bot.name}`] : [])]
  if (bot.description) lines.push(`  ${clean(bot.description)}`)
  if (!bot.projects.length && !bot.chats.length) lines.push("", "No chats yet.")
  for (const project of bot.projects) {
    lines.push("", `${clean(project.directory)}  ${STATE_WORDS[project.state]} · ${plural(project.sessions.length, "chat")}`)
    for (const session of [...project.sessions].sort((a, b) => b.updatedAt - a.updatedAt)) {
      const used = session.usedModel
      const suffix = used ? ` · ${used.different ? "ran on" : "last used"} ${clean(used.provider)}/${clean(used.model)}${used.different && session.configuredModel ? ` instead of ${clean(session.configuredModel.model)}` : ""}` : ""
      lines.push(`  ${clean(session.status).padEnd(18)} ${ago(session.updatedAt, now).padStart(8)}  ${session.sessionId}  ${clean(session.title) || "(untitled)"}${suffix}`)
    }
  }
  if (bot.chats.length) {
    lines.push("", `In ${clean(bot.origin)}:`)
    for (const chat of bot.chats) lines.push(`  ${(chat.running ? "running" : "finished").padEnd(18)} ${(chat.at ? ago(chat.at, now) : "").padStart(8)}  ${chat.id}  ${clean(chat.title?.trim() || (chat.source ? `${chat.source} session` : "session"))}`)
  }
  if (bot.schedules.length) {
    lines.push("", "Schedules:")
    for (const schedule of bot.schedules) {
      const next = schedule.nextWakeAt !== undefined && schedule.nextWakeAt > now ? ` · next in ${span(schedule.nextWakeAt - now)}` : ""
      lines.push(`  ${clean(schedule.trigger)}  ${clean(schedule.name)}  ${clean(schedule.state)} · ${plural(schedule.runs, "run")}${next}  ${clean(schedule.directory)}`)
    }
  }
  return lines.join("\n") + "\n"
}

const WHO = { user: "Asked", assistant: "Answered", tool: "Tool" } as const
const printable = (text: string) => text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, " ")

/** The newest messages of a chat in its app, oldest first; a tool is one line. */
export function botReadText(bot: BotView, chat: string, report: BotActivityReport, now: number): string {
  const title = bot.chats.find((entry) => entry.id === chat)?.title?.trim()
  const lines = [`${clean(bot.name)} · ${chat}${title ? ` · ${clean(title)}` : ""}`, ...(report.more ? ["Older messages are in the app."] : [])]
  for (const message of report.messages) {
    if (message.role === "tool") { lines.push(`  ${clean(message.tool ?? "tool")}${message.text ? `: ${clean(message.text).slice(0, 160)}` : ""}`); continue }
    lines.push("", `${WHO[message.role]}${message.at !== undefined ? ` · ${ago(message.at, now)}` : ""}`, printable(message.text))
  }
  if (!report.messages.length) lines.push("No messages yet.")
  return lines.join("\n") + "\n"
}
