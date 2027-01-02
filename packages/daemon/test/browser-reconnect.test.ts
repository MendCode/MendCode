import { expect, test } from "bun:test"
import { background } from "../src/browser-extension-files"

test("overlapping worker starts keep one reply channel, even across a reconnect", async () => {
  const event = () => ({ addListener(fn: Function) { this.fire = fn }, fire: (() => {}) as Function })
  const messages: unknown[] = []
  const channel = () => ({ onMessage: event(), onDisconnect: event(), postMessage: (m: unknown) => messages.push(m) })
  const ports: ReturnType<typeof channel>[] = []
  const url = "http://127.0.0.1/dashboard"
  const session = { tabs: [] as number[], group: -1 }
  const chrome = {
    runtime: { getURL: String, onInstalled: event(), onStartup: event(), connectNative() {
      const port = channel()
      ports.push(port)
      return port
    } },
    alarms: { create() {}, onAlarm: event() },
    storage: {
      local: { get: async () => ({ sites: [new URL(url).origin] }) },
      session: { get: async () => session, set: async (state: object) => Object.assign(session,state) },
    },
    permissions: { contains: async () => true },
    tabs: {
      create: async ({ url }: { url: string }) => ({ id: 4, url }),
      group: async () => 1,
      get: async (id: number) => ({ id, url, groupId: 1 }),
    },
    tabGroups: { update: async () => {} },
  }
  new Function("chrome", "fetch", background)(chrome, async () => ({ json: async () => ({}) }))
  chrome.runtime.onInstalled.fire()
  chrome.runtime.onStartup.fire()
  await Bun.sleep(0)
  expect(ports).toHaveLength(1)
  const first = ports[0]!
  const pending = first.onMessage.fire({ id: 1, op: "tabs" }, first)
  first.onDisconnect.fire()
  chrome.alarms.onAlarm.fire({ name: "mendcode-reconnect" })
  await pending
  expect(ports).toHaveLength(2)
  const second = ports[1]!
  first.onDisconnect.fire()
  await second.onMessage.fire({ id: 2, op: "open", url }, second)
  await second.onMessage.fire({ id: 3, op: "tabs" }, second)
  const tab = { tabId: 4, url, title: "" }
  expect(messages).toEqual([
    expect.objectContaining({ type: "hello" }), expect.objectContaining({ type: "hello" }),
    { id: 2, ok: true, data: tab }, { id: 3, ok: true, data: [tab] },
  ])
})
