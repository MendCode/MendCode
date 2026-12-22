import type { SessionSummary, Settings } from "@mendcode/protocol"
import { featureOn } from "@mendcode/protocol/wire"
import { gatedHint } from "../../view/commands"
import type { WhatsNewAction, WhatsNewChange, WhatsNewCost, WhatsNewPick } from "../../view/whatsnew-page"
import { createWhatsNewState, preload, whatsNewKey } from "../lazy-pages"
import type { AppContext } from "./context"

/** Most changes one `/whatsnew` call carries. */
const MAX_SENT_CHANGES = 80
const USAGE = "usage: /whatsnew [all]"

/**
 * Local highlights and the complete changelog; only an explicit, confirmed p asks a model.
 * Nothing loads until /whatsnew opens. Trying a command only prepares the prompt.
 */
export function createWhatsNew(ctx: AppContext) {
  const { input, state, editor, say, requestFrame } = ctx
  let visit = 0

  /** Counts over the lists the terminal already holds: the reasons the page gives are read from these. */
  function facts() {
    const chats = new Map<string, SessionSummary>([...(state.homeRecent ?? []), ...state.sessions].map((session) => [session.sessionId, session]))
    const all = [...chats.values()]
    return { hubChats: all.filter((session) => session.hub).length, folders: new Set(all.map((session) => session.directory)).size, chats: all.length, bots: state.botsKnown === true }
  }

  async function command(args: string) {
    const word = args.trim().toLowerCase()
    if (word && word !== "all") return say(USAGE, "warning")
    if (!featureOn(state.settingsNow, "whats_new")) return say(`/whatsnew · ${gatedHint("whats_new", state.settingsNow) ?? "off"}`, "info")
    visit++
    await preload("whatsnew")
    const [{ listedChanges, itemKey }, { plainItem }, { localHighlights, readPreferences }] = await Promise.all([import("../../changelog"), import("@mendcode/protocol/changelog"), import("../../whats-new-highlights")])
    const preferences = readPreferences(input.dataDir)
    const typed = (state.recall?.prompts ?? []).filter((entry) => entry.kind === "command" || entry.kind === "shell").map((entry) => entry.text.trim())
    let changes: WhatsNewChange[]
    try {
      const seen = new Set(preferences.seen)
      changes = listedChanges(input.version).map(({ section, group, current, item }) => {
        const id = `${section}:${itemKey(item)}`
        return { id, section, group, current, text: plainItem(item), fresh: !seen.has(id) }
      })
    } catch (error) { return say(error instanceof Error ? error.message : String(error), "error") }
    const picks = word === "all" ? [] : localHighlights(facts(), { ...preferences, used: [...preferences.used, ...typed] })
    state.whatsNew = createWhatsNewState({ all: word === "all", ...(input.version ? { version: input.version } : {}), changes, picks })
    state.page = "whatsnew"
    requestFrame()
  }

  async function personalize() {
    const page = state.whatsNew
    if (!page || page.status === "loading") return
    const token = ++visit
    const live = () => token === visit && state.page === "whatsnew" && state.whatsNew === page
    const failWith = (message: string) => { if (live()) { page.personalizing = false; page.status = "error"; page.error = message; requestFrame() } }
    if (input.remote) return failWith("a model can only be asked on the machine that runs MendCode: its memories and settings are there")
    const sent = page.changes.slice(0, MAX_SENT_CHANGES).map((change) => `- [${change.section}] ${change.text}`).join("\n").slice(0, 16000)
    if (!sent.length) return failWith("no changes to ask about")
    const request = { type: "whatsnew.ask", directory: input.directory ?? ".", version: input.version ?? "dev", changes: sent, ...(state.sessionId ? { sessionId: state.sessionId } : {}) }
    if (!page.personalizing) {
      const planned = await input.send({ ...request, dryRun: true } as never)
      if (!live()) return
      if (!planned.ok) return failWith(planned.error.message)
      page.cost = planned.result as WhatsNewCost
      page.personalizing = true
      return requestFrame()
    }
    page.personalizing = false
    page.status = "loading"
    requestFrame()
    const reply = await input.send(request as never)
    if (!live()) return
    if (!reply.ok) return failWith(reply.error.message)
    const result = reply.result as WhatsNewCost & { suggestions?: WhatsNewPick[] }
    page.cost = { model: result.model, estimate: result.estimate, ...(result.cached ? { cached: true } : {}), ...(result.usage ? { usage: result.usage } : {}) }
    const suggestions = result.suggestions ?? []
    if (!suggestions.length) return failWith("the model found nothing in these changes that fits what you usually do")
    // Explicit model suggestions never displace the hand-written local highlights; the list goes to the first of them.
    const first = page.picks.length
    page.picks.push(...suggestions)
    if (page.browsing) page.selected = page.picks.length
    else { page.selected = first; page.button = 0; page.detailScroll = 0 }
    page.status = "ready"
    requestFrame()
  }

  async function act(pickIndex: number, kind: "apply" | "command") {
    const page = state.whatsNew
    const pick = page?.picks[pickIndex]
    if (!page || !pick) return
    if (kind === "command" && pick.command) {
      const tried = pick.command
      await remember((preferences) => { preferences.used = [...new Set([...preferences.used, tried])] })
      // The command waits in the prompt: the user runs it with Enter, or edits it.
      visit++
      state.page = "chat"
      editor.clear()
      state.shellMode = !tried.startsWith("/")
      editor.insert(tried)
      say(`${tried} is in the prompt · enter runs it`, "info")
      return
    }
    if (!pick.patch) return
    const reply = await input.send({ type: "settings.set", patch: pick.patch } as never)
    if (!reply.ok) { say(reply.error.message, "error"); return }
    state.settingsNow = (reply.result?.settings as Settings | undefined) ?? state.settingsNow
    pick.done = `applied · ${pick.diff?.[0] ?? "settings saved"}`
    say("settings saved · every terminal has them", "success")
  }

  async function remember(change: (preferences: import("../../whats-new-highlights").Preferences) => void) {
    const { readPreferences, savePreferences } = await import("../../whats-new-highlights")
    const preferences = readPreferences(input.dataDir)
    change(preferences)
    savePreferences(input.dataDir, preferences)
  }

  async function markSeen(ids: readonly string[]) {
    const page = state.whatsNew
    if (!page) return
    const wanted = new Set(ids)
    const fresh = [...page.picks.filter((pick) => pick.id && !pick.seen && wanted.has(pick.id)).map((pick) => pick.id!), ...page.changes.filter((change) => change.id && change.fresh && wanted.has(change.id)).map((change) => change.id!)]
    if (!fresh.length) return
    for (const pick of page.picks) if (pick.id && wanted.has(pick.id)) pick.seen = true
    for (const change of page.changes) if (change.id && wanted.has(change.id)) change.fresh = false
    await remember((preferences) => { preferences.seen = [...new Set([...preferences.seen, ...fresh])] })
  }

  async function readMore(pick: WhatsNewPick) {
    const [{ createTextPageState }, { highlights }, { listedChanges }, { plainItem }] = await Promise.all([import("../../view/text-page"), import("../../whats-new-highlights"), import("../../changelog"), import("@mendcode/protocol/changelog")])
    const written = highlights.find((highlight) => highlight.id === pick.id)
    const change = written && listedChanges(input.version).find(({ item }) => item.includes(written.change))
    state.textPage = createTextPageState({ title: pick.headline ?? "What's new", sections: [
      { lines: [change ? plainItem(change.item) : pick.text] },
      { heading: "Try it", lines: [pick.command ?? ""] },
      ...(written ? [{ heading: "Useful for", lines: [written.audience] }] : []),
      ...(change ? [{ heading: "Since", lines: [change.section] }] : []),
    ] })
    state.textReturn = "whatsnew"
    state.page = "text"
  }

  async function run(action: WhatsNewAction) {
    const page = state.whatsNew!
    if (action.type === "personalize") return personalize()
    if (action.type === "seen") return markSeen(action.ids)
    if (action.type === "mark-all") return markSeen([...page.picks, ...page.changes].flatMap((item) => item.id ?? []))
    if (action.type === "close") { visit++; state.page = "chat"; return }
    if (action.type === "none") return
    const pick = page.picks[action.pick]
    if (!pick) return
    if (pick.id) await markSeen([pick.id])
    if (action.type === "read") return readMore(pick)
    if (action.type === "apply" || action.type === "command") return act(action.pick, action.type)
    const id = pick.id
    if (id) await remember((preferences) => { preferences.dismissed = [...new Set([...preferences.dismissed, id])] })
    page.picks.splice(action.pick, 1)
    page.detail = false
    page.button = 0
  }

  async function key(raw: string) {
    // A paste arrives as one string: each character is a key, as typing it would be.
    const keys = /^[\x20-\x7e\u00a0-\uffff]{2,}$/u.test(raw) ? [...raw] : [raw]
    for (const each of keys) {
      const page = state.whatsNew
      if (!page) { state.page = "chat"; break }
      const result = whatsNewKey(page, each)
      // The call in flight fills the page object it was started for, so the new state is copied into that object.
      Object.assign(page, result.state)
      await run(result.action)
      if (state.page !== "whatsnew") break
    }
    requestFrame()
  }

  return { command, key }
}
