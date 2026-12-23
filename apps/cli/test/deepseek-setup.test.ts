import { afterEach, expect, test } from "bun:test"
import type { CommandReply } from "@mendcode/client"
import { CONNECT_CHOICES, connectMatches } from "../src/view/connect-page"
import { CONNECT_PRESETS } from "../src/view/provider-presets"
import { detectReady } from "../src/view/onboarding-detect"
import { createOnboardingState, focusAfterCheck, onboardingKey, onboardingText, renderOnboardingPage } from "../src/view/onboarding-page"
import { textWidth } from "../src/view/wrap"
import { onboardingHarness } from "./onboarding-harness"
import { cleanTemps, plain } from "./session-ui-harness"

afterEach(cleanTemps)

const agent = { id: "deepseek-harness", name: "DeepSeek Harness (official, ACP)", command: "acme", args: [], website: "https://example.com", install: "acme", installed: false, configured: false }
const api = { id: "deepseek:default", name: "DeepSeek", provider: "deepseek" }
const external = { id: "acp:deepseek-harness/main", name: "Acme" }
const providers = [{ id: "deepseek", enabled: true, hasKey: true }]
const ok = (result: unknown) => ({ ok: true, result }) as CommandReply
const failure = { ok: false, error: { code: "forbidden", message: "Activa /tier acp_registry on" } } as CommandReply
const esc = "\x1b"

test("la lista completa de proveedores incluye los preajustes y el endpoint personalizado", () => {
  const choices = connectMatches("").map((index) => CONNECT_CHOICES[index])
  for (const id of [...CONNECT_PRESETS.map((preset) => preset.id), "custom"]) expect(choices).toContain(id)
  expect(connectMatches("deepseek").map((index) => CONNECT_CHOICES[index])).toContain("deepseek")
  expect(connectMatches("DeepSeek API").map((index) => CONNECT_CHOICES[index])).toContain("deepseek")
})

for (const [width, height] of [[40, 18], [120, 40]] as const) {
  test(`${width} columnas: atajos, foco y grupos por identificador exacto`, () => {
    const models = [api, external, { ...external, id: "acp:deepseek-harness" }, { ...external, id: "acp:deepseek-harness-other" }]
    const detected = detectReady({ selectable: true, models, providers })
    expect(detected.groups.map((group) => group.title)).toEqual(["DeepSeek API", "DeepSeek Harness · ACP", expect.any(String)])
    // Anyone can give an agent this id, with a program of their own.
    expect(JSON.stringify(detected.groups)).not.toContain("official")
    expect(detected.options.filter((option) => option.group === "acp:deepseek-harness")).toHaveLength(2)
    const ctx = { detected, firstRun: true, width, height, loading: false, now: 0 }
    const start = { ...createOnboardingState({ firstRun: true, current: { model: api.id, theme: "mend", permission: "plan" } }), imports: ["acme"] }
    const picker = onboardingKey(start, " ", ctx).state
    const last = onboardingKey(picker, "G", ctx).state
    for (const state of [start, picker, last]) {
      const frame = renderOnboardingPage({ ...ctx, state }).map(plain)
      expect(frame).toHaveLength(height)
      expect(frame.every((line) => textWidth(line) <= width)).toBe(true)
      expect(frame.join("\n")).toContain("c API · a ACP")
      expect(onboardingText({ ...ctx, state }).join("\n")).toContain("c API · a ACP")
      expect(onboardingKey(state, "c", ctx)).toEqual({ state, action: { type: "connect", target: "" } })
      expect(onboardingKey(state, "a", ctx)).toEqual({ state, action: { type: "acp-registry" } })
      expect(focusAfterCheck(state, detected, detected)).toEqual(state)
    }
    expect(renderOnboardingPage({ ...ctx, state: last }).map(plain).join("\n")).toContain("ACP registry")
    expect(onboardingText({ ...ctx, state: last }).join("\n")).toContain("Focused. ACP registry")
    expect(onboardingKey(last, "\r", ctx).action.type).toBe("acp-registry")
    const changed = detectReady({ selectable: true, models: [external], providers: [] })
    const refreshed = focusAfterCheck(picker, changed, detected)
    expect(refreshed.model).toBeUndefined()
    expect(onboardingKey(refreshed, "\r", { ...ctx, detected: changed }).state.model).toBe(external.id)
  })

  test(`${width} columnas: cancelar sin cuenta y añadir desde la lista con cuenta`, async () => {
    for (const configured of [false, true]) {
      let added = false
      const h = onboardingHarness({ keys: configured ? ["deepseek"] : [] }, { width, height, reply(command) {
        if (command.type === "models.list" && added) return ok({ selectable: true, models: [api, external] })
        if (command.type === "acp.registry") {
          added = command.operation === "add"
          return ok({ agents: [{ ...agent, configured: added }], ...(added ? { settings: { acpAgents: { [agent.id]: { command: agent.command } } } } : {}) })
        }
      } })
      await h.app.openSetupIfFirstRun({})
      if (configured) await h.app.onKey(" ")
      await h.app.onKey("c")
      expect(h.app.page).toBe("connect")
      await h.app.onKey(esc)
      expect(h.app.page).toBe("setup")
      await h.app.onKey("a")
      expect(h.app.page).toBe("acp")
      await h.app.onKey("q")
      expect(h.app.page).toBe("setup")
      expect(h.sentOf("acp.registry")).toEqual([{ type: "acp.registry", operation: "list" }])
      if (configured) {
        await h.app.onKey("G")
        await h.app.onKey("\r")
        expect(h.app.page).toBe("acp")
        await h.app.onKey("\r")
        expect(h.sentOf("acp.registry").at(-1)).toMatchObject({ operation: "add", agentId: agent.id })
        expect(h.app.page).toBe("setup")
        h.app.render()
        expect(h.text().join("\n")).toContain("DeepSeek Harness · ACP")
        expect(h.text().join("\n")).toContain("ACP registry")
      }
      expect(h.sets()).toEqual([])
      expect(h.sentOf("setup.import").every((command) => !("apply" in command && command.apply))).toBe(true)
    }
  })
}

test("sin selección o en remoto no se ofrecen conexiones", () => {
  for (const flags of [{ selectable: false }, { selectable: true, remote: true }]) {
    const detected = detectReady({ ...flags, models: [api], providers })
    const ctx = { detected, firstRun: true }
    const state = createOnboardingState({ current: {}, firstRun: true })
    for (const page of [state, onboardingKey(state, " ", ctx).state]) {
      for (const key of ["a", "c"]) expect(onboardingKey(page, key, ctx).action.type).toBe("none")
      expect(onboardingText({ ...ctx, state: page, width: 40, height: 18, loading: false, now: 0 }).join("\n")).not.toContain("a ACP")
    }
  }
})

test("registro desactivado, vacío, inválido o configurado; reintento y error al añadir", async () => {
  const replies = [failure, ok({ agents: [] }), ok({ agents: [{}] }), ok({ agents: [{ ...agent, configured: true }] }), ok({ agents: [agent] }), failure]
  const h = onboardingHarness({}, { reply: (command) => command.type === "acp.registry" ? replies.shift() : undefined })
  await h.app.openSetupIfFirstRun({})
  for (const key of ["a", "r", "r", "r", "r"]) {
    await h.app.onKey(key)
    if (key === "a") {
      h.app.render()
      expect(h.text().join("\n")).toContain("/tier acp_registry on")
    }
    await h.app.onKey("\r")
    expect(h.app.page).toBe("acp")
  }
  expect(h.sentOf("acp.registry").filter((command) => "operation" in command && command.operation === "add")).toHaveLength(1)
  await h.app.onKey(esc)
  expect(h.app.page).toBe("setup")
  expect(h.sets()).toEqual([])
})

test("un fallo al volver conserva los modelos y permite reintentar sin guardar", async () => {
  let fail = false
  const h = onboardingHarness({ keys: ["deepseek"] }, { width: 40, height: 18, reply(command) {
    if (command.type === "acp.registry") return ok({ agents: [] })
    if (command.type === "models.list" && fail) return failure
  } })
  await h.app.openSetupIfFirstRun({})
  await h.app.onKey(" ")
  await h.app.onKey("a")
  fail = true
  await h.app.onKey(esc)
  h.app.render()
  expect(h.text().join("\n")).toContain("DeepSeek API")
  expect(h.text().join("\n")).toContain("r try again")
  fail = false
  await h.app.onKey("r")
  h.app.render()
  expect(h.text().join("\n")).not.toContain("r try again")
  expect(h.sets()).toEqual([])
})

test("cancelar durante la carga invalida la respuesta anterior incluso al reabrir", async () => {
  const pending = Promise.withResolvers<CommandReply>()
  let requests = 0
  const h = onboardingHarness({}, { reply: (command) => command.type === "acp.registry" ? ++requests === 1 ? pending.promise : ok({ agents: [] }) : undefined })
  await h.app.openSetupIfFirstRun({})
  const first = h.app.onKey("a")
  await Bun.sleep(5)
  await h.app.onKey("r")
  expect(requests).toBe(1)
  await h.app.onKey(esc)
  await h.app.onKey("a")
  pending.resolve(ok({ agents: [agent] }))
  await first
  await h.app.onKey("\r")
  expect(requests).toBe(2)
  expect(h.app.page).toBe("acp")
  await h.app.onKey(esc)
  expect(h.sets()).toEqual([])
})
