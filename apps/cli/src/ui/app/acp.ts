import type { AcpRegistryReport, Settings } from "@mendcode/protocol"
import type { AppContext } from "./context"
import { acpPageKey, createAcpPageState, preload } from "../lazy-pages"

export function createAcp(ctx: AppContext) {
  const { state, input, requestFrame } = ctx
  let back: (() => Promise<void>) | undefined
  let generation = 0

  async function leaveRegistry() {
    generation++
    const resume = back
    back = undefined
    if (resume) await resume()
    else state.page = "chat"
    requestFrame()
  }

  async function openAcpRegistry(resume: () => Promise<void>) {
    const origin = state.onboarding
    if (input.remote || !origin?.detected?.canRegister || back) return
    const request = ++generation
    await preload("acp")
    if (generation !== request || state.page !== "setup" || state.onboarding !== origin) return
    back = resume
    state.acpState = { ...createAcpPageState(), registry: { agents: [], selected: 0 } }
    state.page = "acp"
    await loadRegistry()
  }

  async function loadAcp() {
    const request = ++generation
    const reply = await input.send({ type: "settings.get" })
    if (request !== generation || state.page !== "acp") return
    state.acpState.loading = false
    if (reply.ok) {
      state.settingsNow = (reply.result?.settings as Settings | undefined) ?? state.settingsNow
      delete state.acpState.error
    } else state.acpState.error = reply.error.message
    requestFrame()
  }

  async function openAcp() {
    back = undefined
    const request = ++generation
    await preload("acp")
    if (request !== generation) return
    state.acpState = { ...createAcpPageState(), loading: true }
    state.page = "acp"
    requestFrame()
    await loadAcp()
  }

  async function loadRegistry(agentId?: string) {
    if (input.remote || state.acpState.loading || (agentId && state.settingsNow.acpAgents?.[agentId])) return
    const request = ++generation
    const origin = state.onboarding
    state.acpState.loading = true
    requestFrame()
    const reply = await input.send({ type: "acp.registry", operation: agentId ? "add" : "list", ...(agentId ? { agentId } : {}) })
      .catch((error: unknown) => ({
        ok: false as const,
        error: {
          code: "registry-unavailable",
          message: error instanceof Error && error.name === "TimeoutError"
            ? "The registry did not answer in time · r to try again"
            : "The registry could not be read · r to try again",
        },
      }))
    if (request !== generation || state.page !== "acp" || (back && origin !== state.onboarding)) return
    state.acpState.loading = false
    if (reply.ok) {
      const report = reply.result as (AcpRegistryReport & { settings?: Settings }) | undefined
      if (!Array.isArray(report?.agents) || !report.agents.every((agent) => agent && typeof agent.id === "string" && /^[\w.-]+$/.test(agent.id)
        && typeof agent.name === "string" && typeof agent.command === "string" && Array.isArray(agent.args) && agent.args.every((arg) => typeof arg === "string")
        && typeof agent.install === "string" && typeof agent.website === "string" && typeof agent.installed === "boolean" && typeof agent.configured === "boolean")) {
        state.acpState.registry = { agents: [], selected: 0 }
        state.acpState.error = "The registry's list is not valid · r to try again"
        requestFrame()
        return
      }
      const previous = state.acpState.registry
      const id = previous?.agents[previous.selected]?.id
      const selected = Math.max(0, report.agents.findIndex((agent) => agent.id === id))
      state.acpState.registry = { agents: report.agents, selected }
      if (report.settings) state.settingsNow = report.settings
      delete state.acpState.error
      if (agentId && back) return leaveRegistry()
      if (agentId) ctx.say("agent added · pick it in /model", "success")
    } else state.acpState.error = reply.error.message
    requestFrame()
  }

  async function acpKey(key: string) {
    if (state.page !== "acp") return
    if (back && (key === "\x1b" || key === "q")) return leaveRegistry()
    if (state.acpState.loading) {
      if (key === "\x1b" || key === "q") await leaveRegistry()
      return
    }
    const result = acpPageKey(state.acpState, key, state.settingsNow.acpAgents ?? {})
    state.acpState = result.state
    const { action } = result
    if (action.type === "close") state.page = "chat"
    else if (action.type === "refresh") await loadAcp()
    else if (action.type === "registry") await loadRegistry()
    else if (action.type === "registry-add") await loadRegistry(action.agentId)
    else if (action.type === "save" || action.type === "remove") {
      const reply = await input.send({ type: "settings.set", patch: { acpAgents: { [action.name]: action.type === "remove" ? null : action.config } } })
      if (reply.ok) {
        state.settingsNow = (reply.result?.settings as Settings | undefined) ?? state.settingsNow
        state.acpState = { selected: state.acpState.selected }
        ctx.say(action.type === "remove" ? "agent removed" : "agent saved", "success")
        await loadAcp()
      } else state.acpState.error = reply.error.message
    }
    requestFrame()
  }

  return { openAcp, openAcpRegistry, acpKey }
}
