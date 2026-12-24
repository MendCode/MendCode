import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import type { ModelInfo } from "@mendcode/protocol"
import { createModelDiscovery, DISCOVERY_RETRY_MS, DISCOVERY_SWEEP_MS, newModelsNotice, type DiscoverySource } from "../src/model-discovery"

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const temp = () => { const dir = mkdtempSync(path.join(tmpdir(), "model-discovery-")); dirs.push(dir); return dir }
const model = (id: string, name = id, provider?: string): ModelInfo => ({ id, name, efforts: [], ...(provider ? { provider } : {}) })

/** A provider whose live list is whatever `list` holds when it is asked; `fail` makes the next asks throw. */
function liveProvider(name: string, list: ModelInfo[]) {
  const state = { list, shown: [...list], fail: 0, asked: 0 }
  const source: DiscoverySource = {
    name,
    refresh: async () => {
      state.asked += 1
      if (state.fail > 0) { state.fail -= 1; throw new Error("The operation timed out.") }
      state.shown = [...state.list]
      return true
    },
  }
  return { state, source }
}

/** A fake timer: `fire()` runs the armed callback, `armed` says when it was due. */
function fakeTimer() {
  const timer: { armed?: number; run?: () => void } = {}
  return {
    timer,
    setTimer: (ms: number, run: () => void) => { timer.armed = ms; timer.run = run; return { cancel: () => { delete timer.run; delete timer.armed } } },
    fire: async () => { const run = timer.run!; delete timer.run; run(); await Bun.sleep(0); await Bun.sleep(0) },
  }
}

describe("new models show by themselves", () => {
  test("a model the provider adds between two refreshes is listed and said once; the first look only remembers", async () => {
    const dir = temp()
    const chatgpt = liveProvider("ChatGPT", [model("gpt-6-astra", "GPT-6 Astra"), model("gpt-6.2-astra", "GPT-6.2 Astra")])
    const notices: string[] = []
    const discovery = createModelDiscovery({ dir, sources: () => [chatgpt.source], models: () => chatgpt.state.shown, notify: (text) => notices.push(text) })
    await discovery.refresh()
    expect(notices).toEqual([])
    // OpenAI releases a model: the next refresh lists it and the terminal is told.
    chatgpt.state.list = [model("gpt-6.3-astra", "GPT-6.3 Astra"), ...chatgpt.state.list]
    await discovery.refresh()
    expect(notices).toEqual(["New model available: GPT-6.3 Astra · /model to use it"])
    // Said once: further refreshes and listings stay quiet.
    await discovery.refresh()
    expect(notices).toHaveLength(1)
    expect(JSON.parse(readFileSync(path.join(dir, "known-models.json"), "utf8")).providers.chatgpt).toContain("gpt-6.3-astra")
  })

  test("a failing refresh keeps the last list, is retried sooner with backoff, and the model shows once it succeeds", async () => {
    const dir = temp()
    const chatgpt = liveProvider("ChatGPT", [model("gpt-6-astra")])
    const notices: string[] = []
    const log: string[] = []
    const clock = fakeTimer()
    const discovery = createModelDiscovery({ dir, sources: () => [chatgpt.source], models: () => chatgpt.state.shown, notify: (text) => notices.push(text), log: (line) => log.push(line), setTimer: clock.setTimer })
    discovery.start(1_000)
    expect(clock.timer.armed).toBe(1_000)
    await clock.fire()
    expect(clock.timer.armed).toBe(DISCOVERY_SWEEP_MS)
    chatgpt.state.list = [...chatgpt.state.list, model("gpt-6.3-astra", "GPT-6.3 Astra")]
    chatgpt.state.fail = 2
    await clock.fire()
    expect(chatgpt.state.shown.map((entry) => entry.id)).toEqual(["gpt-6-astra"])
    expect(log.some((line) => line.includes("The operation timed out."))).toBe(true)
    expect(clock.timer.armed).toBe(DISCOVERY_RETRY_MS)
    await clock.fire()
    expect(clock.timer.armed).toBe(DISCOVERY_RETRY_MS * 2)
    expect(notices).toEqual([])
    await clock.fire()
    expect(notices).toEqual(["New model available: GPT-6.3 Astra · /model to use it"])
    expect(discovery.failures()).toBe(0)
    expect(clock.timer.armed).toBe(DISCOVERY_SWEEP_MS)
    discovery.stop()
    expect(clock.timer.run).toBeUndefined()
  })

  test("once stopped nothing is read again, also mid-sweep, and a failure of its own is a line in the log", async () => {
    // A terminal that hosted the daemon lives on after it: its store is closed and every read throws.
    const closed = () => { throw new Error("Database has closed") }
    const clock = fakeTimer(), log: string[] = []
    let reads = 0, release = () => {}
    const discovery = createModelDiscovery({ dir: temp(), sources: () => [{ name: "slow", refresh: () => new Promise((resolve) => { release = () => resolve(true) }) }], models: () => { reads += 1; return closed() }, notify: () => {}, setTimer: clock.setTimer })
    discovery.start(1)
    await clock.fire()
    discovery.stop()
    release()
    await Bun.sleep(0)
    await discovery.refresh()
    expect(reads).toBe(0)
    expect(clock.timer.run).toBeUndefined()
    const broken = createModelDiscovery({ dir: temp(), sources: closed, models: () => [], notify: () => {}, log: (line) => log.push(line), setTimer: clock.setTimer })
    broken.start(1)
    await clock.fire()
    expect(log).toEqual(["model lists not refreshed: Database has closed"])
    expect(clock.timer.armed).toBe(DISCOVERY_RETRY_MS)
    broken.stop()
  })

  test("every provider is covered: an API provider's new model is said; one connected for the first time is not announced in full", async () => {
    const dir = temp()
    const openrouter = liveProvider("openrouter", [model("openrouter:google/gemini-3-pro", "Gemini 3 Pro · OpenRouter", "openrouter")])
    const notices: string[] = []
    let sources = [openrouter.source]
    let google: ReturnType<typeof liveProvider> | undefined
    const discovery = createModelDiscovery({ dir, sources: () => sources, models: () => [...openrouter.state.shown, ...google?.state.shown ?? []], notify: (text) => notices.push(text) })
    await discovery.refresh()
    google = liveProvider("google", Array.from({ length: 30 }, (_, index) => model(`google:gemini-${index}`, `Gemini ${index}`, "google")))
    sources = [openrouter.source, google.source]
    await discovery.refresh()
    expect(notices).toEqual([])
    openrouter.state.list = [...openrouter.state.list, model("openrouter:openai/gpt-6.3-astra", "GPT-6.3 Astra · OpenRouter", "openrouter")]
    google.state.list = [...google.state.list, model("google:gemini-4-pro", "Gemini 4 Pro", "google")]
    await discovery.refresh()
    expect(notices).toEqual(["New models available: GPT-6.3 Astra · OpenRouter, Gemini 4 Pro · /model to use them"])
  })

  test("a model found while no terminal listened is said again when a terminal next lists the models, then never", async () => {
    const dir = temp()
    const chatgpt = liveProvider("ChatGPT", [model("gpt-6-astra")])
    const notices: string[] = []
    const discovery = createModelDiscovery({ dir, sources: () => [chatgpt.source], models: () => chatgpt.state.shown, notify: (text) => notices.push(text) })
    await discovery.refresh()
    chatgpt.state.list = [...chatgpt.state.list, model("gpt-6.3-astra", "GPT-6.3 Astra")]
    await discovery.refresh()
    // A new daemon (or a terminal opened later) reads the same file.
    const later = createModelDiscovery({ dir, sources: () => [], models: () => chatgpt.state.shown, notify: (text) => notices.push(text) })
    later.flush()
    later.flush()
    expect(notices).toEqual(["New model available: GPT-6.3 Astra · /model to use it", "New model available: GPT-6.3 Astra · /model to use it"])
  })

  test("a notice left when the daemon stops is not said to it: the next start says it", () => {
    const dir = temp(), notices: string[] = []
    writeFileSync(path.join(dir, "known-models.json"), JSON.stringify({ providers: { openai: ["gpt-6.3-astra"] }, pending: [{ id: "gpt-6.3-astra", name: "GPT-6.3 Astra" }] }))
    const discovery = () => createModelDiscovery({ dir, sources: () => [], models: () => [], notify: (text) => notices.push(text) })
    const stopped = discovery()
    stopped.stop()
    stopped.flush()
    expect(notices).toEqual([])
    discovery().flush()
    expect(notices).toEqual(["New model available: GPT-6.3 Astra · /model to use it"])
  })

  test("many new models at once are counted with the first names, so two releases of one size are two notices", () => {
    const batch = (prefix: string) => newModelsNotice(Array.from({ length: 5 }, (_, index) => ({ id: `${prefix}${index}`, name: `${prefix}${index}` })))
    expect(batch("M")).toBe("5 new models available: M0, M1 and 3 more · /model to use them")
    expect(batch("N")).not.toBe(batch("M"))
  })

  test("a part that finishes loading after the service began to stop asks no source and reads nothing for a refresh already asked", async () => {
    let stopping = false, asked = 0, reads = 0, loaded = () => {}
    const clock = fakeTimer(), notices: string[] = []
    const loading = new Promise<void>((resolve) => { loaded = resolve }).then(() => createModelDiscovery({ dir: temp(), stopping: () => stopping, sources: () => [{ name: "ChatGPT", refresh: async () => { asked++; return true } }], models: () => { reads++; return [] }, notify: (text) => notices.push(text), setTimer: clock.setTimer }))
    const refreshed = loading.then((discovery) => discovery.refresh())
    stopping = true
    loaded()
    await refreshed
    const discovery = await loading
    discovery.start(1)
    discovery.flush()
    expect([asked, reads, notices.length]).toEqual([0, 0, 0])
    expect(clock.timer.run).toBeUndefined()
  })

  test("a source that fails while the service stops is still named to who asked for the refresh, and no other is asked", async () => {
    let fail = () => {}, others = 0
    const discovery = createModelDiscovery({ dir: temp(), sources: () => [{ name: "ChatGPT", refresh: () => new Promise((resolve) => { fail = () => resolve(false) }) }, { name: "other", refresh: async () => { others++; return true } }], models: () => [], notify: () => {} })
    const asked = discovery.refresh()
    await Bun.sleep(0)
    discovery.stop()
    fail()
    expect(await asked).toEqual(["ChatGPT"])
    expect(others).toBe(0)
  })

  test("a refresh names the sources that could not be asked", async () => {
    const chatgpt = liveProvider("ChatGPT", [model("gpt-6-astra")])
    const discovery = createModelDiscovery({ dir: temp(), sources: () => [chatgpt.source], models: () => chatgpt.state.shown, notify: () => {} })
    chatgpt.state.fail = 1
    expect(await discovery.refresh()).toEqual(["ChatGPT"])
    expect(await discovery.refresh()).toEqual([])
  })
})
