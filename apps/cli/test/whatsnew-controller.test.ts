import { afterEach, beforeEach, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import type { AppContext } from "../src/ui/app/context"
import { createWhatsNew } from "../src/ui/app/whats-new"
import { readPreferences } from "../src/whats-new-highlights"

type Request = { type: string; dryRun?: boolean }
let dir: string
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "whatsnew-")) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function open(answer: (request: Request) => unknown = () => { throw Error("nothing may be sent") }) {
  const requests: Request[] = []
  const inserted: string[] = []
  const state = { settingsNow: {}, sessions: [{ sessionId: "a", directory: "/a", hub: "my-hub" }, { sessionId: "b", directory: "/b" }], homeRecent: [{ sessionId: "a", directory: "/a", hub: "my-hub" }], page: "chat" } as unknown as AppContext["state"]
  const controller = createWhatsNew({ state, input: { dataDir: dir, version: "0.0.22", directory: ".", send: async (request: Request) => { requests.push(request); return { ok: true, result: answer(request) } } }, editor: { clear() {}, insert(text: string) { inserted.push(text) } }, say() {}, requestFrame() {} } as unknown as AppContext)
  return { state, controller, requests, inserted }
}

test("opening asks nothing and saves nothing; the first p only estimates and the second one asks", async () => {
  const { state, controller, requests } = open(() => ({ model: "test", estimate: 4200, suggestions: [{ text: "Use the hub." }] }))
  await controller.command("")
  expect(requests).toHaveLength(0)
  expect(existsSync(path.join(dir, "tui", "whats-new.json"))).toBe(false)
  expect(state.whatsNew!.changes.length).toBeGreaterThan(98)
  expect(state.whatsNew!.picks[0]).toMatchObject({ id: "move", reason: "you have 1 chat on a hub" })
  await controller.key("p")
  expect(requests.map((request) => request.dryRun)).toEqual([true])
  await controller.key("\x1b")
  expect(state.page).toBe("whatsnew")
  await controller.key("p")
  await controller.key("p")
  expect(requests.map((request) => request.dryRun)).toEqual([true, true, undefined])
  expect(state.whatsNew!.picks[state.whatsNew!.selected]!.text).toBe("Use the hub.")
})

test("details and dismissals are remembered, m marks everything, and trying only fills the prompt", async () => {
  const { state, controller, inserted } = open()
  await controller.command("")
  const id = state.whatsNew!.picks[0]!.id!
  await controller.key("\r")
  expect(readPreferences(dir).seen).toEqual([id])
  for (const key of ["\t", "\t", "\r"]) await controller.key(key)
  expect(readPreferences(dir).dismissed).toEqual([id])
  await controller.command("")
  expect(state.whatsNew!.picks.some((pick) => pick.id === id)).toBe(false)
  await controller.key("m")
  expect(state.whatsNew!.changes.every((change) => !change.fresh) && state.whatsNew!.picks.every((pick) => pick.seen)).toBe(true)
  const command = state.whatsNew!.picks[0]!.command!
  await controller.key("\r")
  await controller.key("\r")
  expect(inserted).toEqual([command])
  expect(state.page).toBe("chat")
  expect(readPreferences(dir).used).toEqual([command])
})

test("read more opens the whole item of the changelog", async () => {
  const { state, controller } = open()
  await controller.command("")
  for (const key of ["\r", "\t", "\r"]) await controller.key(key)
  expect(state.page).toBe("text")
  expect(JSON.stringify(state.textPage)).toContain("your branch is not touched")
})

test("/whatsnew all is the changelog alone, searchable", async () => {
  const { state, controller } = open()
  await controller.command("all")
  expect(state.whatsNew).toMatchObject({ all: true, picks: [], browsing: true })
  await controller.key("/")
  await controller.key("sync hub")
  expect(state.whatsNew!.search.query).toBe("sync hub")
})
