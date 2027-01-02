import type { CommandInput } from "@mendcode/client"
import type { BotActivityReport, BotListReport, SessionId } from "@mendcode/protocol"
import { PROGRAM_NAME } from "@mendcode/program"
import type { AgentAutomation } from "./agent-args"
import type { Automation, Common } from "./automation"
import { botListText, botReadText, botShowText, findBot, resolveBot, type BotView } from "./bot-output"

export type BotAutomation = Extract<AgentAutomation, { kind: "agent.bots" | "agent.bot-send" | "agent.bot-read" }>
type Reply = { ok: true; result: Record<string, unknown> } | { ok: false; code: string; message: string }
type Context = {
  directory: string
  now(): number
  request(command: CommandInput): Promise<Reply>
  result(data: Record<string, unknown>, human: string): number
  fail(message: string, exit?: number, code?: string): number
  /** Runs another command in this same process: the chat itself is an ordinary session (`session send`, `export`). */
  run(command: Automation): Promise<number>
}

/** The bots, waiting for the apps they live in; a daemon that does not know `fresh` or `bot` gets the plain question. */
function bots(ctx: Context, command: Extract<CommandInput, { type: "bot.list" }>, fallback = false): Promise<{ ok: true; report: BotListReport } | Extract<Reply, { ok: false }>> {
  return ctx.request(command).then((fresh) => fresh.ok || fresh.code === "forbidden" || fallback === false ? fresh : ctx.request({ type: "bot.list" })).then((reply) => {
  return reply.ok ? { ok: true, report: reply.result as unknown as BotListReport } : reply
  })
}

/** A session's status while it works, waits for the user or holds a queue for them; any other (`completed`, `failed`, `idle`…) is at rest. */
const BUSY = /^(?:running|held|waiting_)/

/** The bot's newest chat at rest in `directory`: a message goes on there, and one at work is left alone. */
const restingChat = (bot: BotView, directory: string) => bot.projects
  .filter((project) => project.directory === directory)
  .flatMap((project) => project.sessions)
  // One through an agent the user set up by hand may be with a bot of the same name on another machine.
  .filter((session) => !session.byHand)
  .filter((session) => !BUSY.test(session.status))
  .sort((a, b) => b.updatedAt - a.updatedAt)[0]?.sessionId as SessionId | undefined

/** Its last chat, here or in its own app. */
const newestChat = (bot: BotView) => [
  ...bot.projects.flatMap((project) => project.sessions).map((session) => ({ id: session.sessionId as string, at: session.updatedAt })),
  ...bot.chats.map((chat) => ({ id: chat.id, at: chat.at ?? 0 })),
].sort((a, b) => b.at - a.at)[0]?.id

/** `bot list|show|send|read`: loaded by the first of them, never by another command. */
export async function runBotAutomation(ctx: Context, command: BotAutomation & Common): Promise<number> {
  if (command.kind === "agent.bots" && !command.name) {
    const listed = await bots(ctx, { type: "bot.list", fresh: true }, true)
    if (!listed.ok) return ctx.fail(listed.message, 1, listed.code)
    return ctx.result(listed.report as unknown as Record<string, unknown>, botListText(listed.report, ctx.now()))
  }
  const name = command.name!
  // What is known already says which bot is meant; then only that one's chats are read again where it lives.
  const known = await bots(ctx, { type: "bot.list" })
  if (!known.ok) return ctx.fail(known.message, 1, known.code)
  let report = known.report
  let found = findBot(report, name)
  // A message waits for the whole list: a bot still on its way may be the one named.
  if (command.kind !== "agent.bot-send" && !found?.own || command.kind === "agent.bot-send" && (!found || report.refreshing)) {
    const response = await bots(ctx, { type: "bot.list", fresh: true, ...(found?.id ? { bot: found.id } : {}) }, true)
    if (response.ok === false) return ctx.fail(response.message, 1, response.code)
    report = response.report
    found = findBot(report, name)
  }
  if (!found) {
    const several = resolveBot(report, name)
    if (several.length > 1) return ctx.fail(`${name} names ${several.length} bots: ${several.map((bot) => bot.id ?? bot.name).join(", ")}`, 1, "ambiguous")
    return ctx.fail(`No bot named ${name}; ${PROGRAM_NAME} bot list shows them`, 1, "not_found")
  }
  if (command.kind === "agent.bots") {
    const refreshed = found
    const diagnostic = await bots(ctx, { type: "bot.list", showModelFor: found.own ? found.name : found.id })
    if (diagnostic.ok === false && (diagnostic.code === "invalid_command") === false) return ctx.fail(diagnostic.message, 1, diagnostic.code)
    if (diagnostic.ok) {
      report = diagnostic.report
      found = findBot(report, name)
      if (found === undefined) {
        const several = resolveBot(report, name)
        if (several.length > 1) return ctx.fail(`${name} names ${several.length} bots: ${several.map((bot) => bot.id ?? bot.name).join(", ")}`, 1, "ambiguous")
        return ctx.fail(`No bot named ${name}; ${PROGRAM_NAME} bot list shows them`, 1, "not_found")
      }
      if (found.own == null && refreshed.own == null && found.id === refreshed.id && found.origin === refreshed.origin) found = { ...refreshed, projects: found.projects }
    }
    return ctx.result({ ...found }, botShowText(found, ctx.now()))
  }

  if (command.kind === "agent.bot-read") {
    const chat = command.chat ?? newestChat(found)
    if (!chat) return ctx.fail(`${found.name} has no chats yet`, 1, "not_found")
    if (found.projects.some((project) => project.sessions.some((session) => session.sessionId === chat))) return ctx.run({ kind: "session.export", id: chat, outputFormat: command.json ? "json" : "markdown", json: command.json })
    if (found.own || !found.id) return ctx.fail(`${found.name} has no chat ${chat}; ${PROGRAM_NAME} bot show ${found.name} lists them`, 1, "not_found")
    const reply = await ctx.request({ type: "bot.activity", origin: found.origin, bot: found.id, session: chat, ...(command.limit ? { limit: command.limit } : {}) })
    if (!reply.ok) return ctx.fail(reply.message.replace(/^\[[A-Z]+\]: /, ""), 1, reply.code)
    return ctx.result({ chat, ...reply.result }, botReadText(found, chat, reply.result as unknown as BotActivityReport, ctx.now()))
  }

  let sessionId: SessionId | undefined = command.fresh ? undefined : restingChat(found, ctx.directory)
  if (!sessionId) {
    if (!found.own && !found.chat) return ctx.fail(`${found.name} cannot be chatted with from here`)
    const home = found.own && !command.projectDir && report.bots.find((bot) => bot.name === found?.name)?.identity.home
    const made = await ctx.request({ type: "session.create", ...(home ? {} : { directory: ctx.directory }), title: "", ...(found.own ? { agent: found.name } : { choice: { model: found.chat! } }) })
    if (!made.ok) return ctx.fail(made.message, 1, made.code)
    sessionId = made.result.sessionId as SessionId
  }
  return ctx.run({ kind: "session.send", id: sessionId, text: command.text, wait: command.wait, approve: false, ...(command.timeoutMs ? { timeoutMs: command.timeoutMs } : {}), json: command.json })
}
