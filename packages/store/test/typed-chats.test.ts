import { afterEach, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createIdFactory, type SessionEvent } from "@mendcode/protocol"
import { openStore } from "../src"
import { createSyncState } from "../src/sync-state"

const ids = createIdFactory()
const opened: Array<{ store: ReturnType<typeof openStore>; dir: string }> = []
afterEach(() => { for (const { store, dir } of opened.splice(0)) { store.close(); rmSync(dir, { recursive: true, force: true }) } })
function open() {
  const dir = mkdtempSync(path.join(tmpdir(), "mend-typed-store-"))
  let at = 1_000
  const store = openStore({ dir, now: () => ++at })
  opened.push({ store, dir })
  return store
}
const typed = (sessionId: string, seq: number, at: number, origin: string) => ({ type: "queue.added", sessionId, seq, at, queueId: ids("queue"), text: "Go on", attachments: [], origin }) as unknown as SessionEvent

test("the chats a person wrote in are listed whatever was used since, and nobody else's", () => {
  const store = open()
  const mine = ids("session")
  store.createSession({ id: mine, title: "Mine", directory: "/p/mine", origin: "tui" })
  store.sessionSink.append({ type: "queue.added", sessionId: mine, queueId: ids("queue"), text: "Hello", attachments: [], origin: "tui" } as never)
  for (let n = 0; n < 12; n++) store.createSession({ id: ids("session"), title: `Agent ${n}`, directory: "/p/agent", origin: "agent" })
  expect(store.listSessions({ limit: 10 }).map((row) => row.sessionId)).not.toContain(mine)
  expect(store.listSessions({ limit: 10, typed: true }).map((row) => row.sessionId)).toEqual([mine])
})

test("the copy of another machine's chat keeps when a person wrote in it, not what an agent sent", () => {
  const store = open()
  const copy = ids("session")
  store.projectSync.ingest({ sessionId: copy, events: [typed(copy, 1, 500, "tui"), typed(copy, 2, 900, "agent")], messages: [], create: { directory: "/srv/game", title: "Copied", createdAt: 400 } })
  expect(store.listSessions({ typed: true })).toMatchObject([{ sessionId: copy, lastHumanAt: 500 }])
})

test("a search takes each word on its own, from the title or the folder", () => {
  const store = open()
  for (const [title, directory] of [["Big plan", "/srv/games/orbit-ops"], ["Orbit OPS", "/srv/other"], ["Orbit engine", "/srv/games/orbit"]] as const) store.createSession({ id: ids("session"), title, directory })
  expect(store.listSessions({ find: "orbit ops" }).map((row) => row.title).sort()).toEqual(["Big plan", "Orbit OPS"])
  expect(store.listSessions({ find: "  " })).toHaveLength(3)
})

test("the copy of a hub's chat made before copies kept who wrote is listed too", () => {
  const store = open()
  const [copy, own] = [ids("session"), ids("session")]
  store.openSyncState(createSyncState, () => undefined)
  store.projectSync.ingest({ sessionId: copy, events: [], messages: [], create: { directory: "/srv/game", title: "Copied", createdAt: 400 } })
  store.createSession({ id: own, title: "Agent", directory: "/p", origin: "agent" })
  const db = new Database(path.join(opened[0]!.dir, "mendd.db"))
  db.query("INSERT INTO sync_sessions(session_id, role) VALUES (?, 'mirror')").run(copy)
  db.close()
  expect(store.listSessions({ typed: true }).map((row) => row.sessionId)).toEqual([copy])
})

test("a search ignores accents and capitals, and the closest title comes before newer chats that only mention the word", () => {
  const store = open()
  const add = (title: string, directory = "/p") => store.createSession({ id: ids("session"), title, directory })
  add("Factura")
  add("Presentación anual")
  for (let n = 0; n < 60; n++) add(`Revisar la factura ${n}`)
  add("Otra cosa", "/p/facturas")
  const titles = (find: string, more = {}) => store.listSessions({ find, limit: 50, ...more }).map((row) => row.title)
  expect(titles("presentacion")).toEqual(["Presentación anual"])
  expect(titles("ANUAL presentación")).toEqual(["Presentación anual"])
  expect(titles("factura").slice(0, 2)).toEqual(["Factura", "Revisar la factura 59"])
  expect([...titles("factura"), ...titles("factura", { offset: 50 })]).toHaveLength(62)
  expect(titles("factura", { offset: 50 }).at(-1)).toBe("Otra cosa")
})

test("the folder that has the name comes before newer chats of folders under it", () => {
  const store = open()
  store.createSession({ id: ids("session"), title: "The one", directory: "/work/orbit" })
  for (let n = 0; n < 60; n++) store.createSession({ id: ids("session"), title: `Newer ${n}`, directory: "/work/orbit/other" })
  expect(store.listSessions({ find: "orbit", limit: 50 })[0]!.title).toBe("The one")
  expect(store.findSessions({ find: "orbit" })).toHaveLength(61)
  // What a list shows: the title and the folder's own name, not the folders above it, and never a chat with no title.
  store.createSession({ id: ids("session"), title: "", directory: "/work/orbit" })
  expect(store.findSessions({ find: "orbit" }, true)).toHaveLength(1)
  expect(store.findSessions({ find: "newer orbit" }, true)).toEqual([])
})

test("what a list shows is ranked as the terminal draws it: a folder of that name before titles that only mention it", () => {
  const store = open()
  const add = (title: string, directory = "/p") => store.createSession({ id: ids("session"), title, directory })
  add("Budget", "/work/ledger")
  add("My ledger", "/p")
  for (let n = 0; n < 60; n++) add(`Older ledger notes ${n}`)
  add("Ledger")
  const [first, second, third] = store.findSessions({ find: "ledger" }, true).map((id) => store.listSessions({ ids: [id] })[0]!.title)
  expect([first, second, third]).toEqual(["Ledger", "Budget", "My ledger"])
})

test("loose letters find a title for a list only when no chat holds what was typed", () => {
  const store = open()
  const add = (title: string) => store.createSession({ id: ids("session"), title, directory: "/p" })
  add("Fix the sidebar")
  add("Other")
  const titles = () => store.findSessions({ find: "fsb" }, true).map((id) => store.listSessions({ ids: [id] })[0]!.title)
  expect(titles()).toEqual(["Fix the sidebar"])
  add("The fsb speed")
  expect(titles()).toEqual(["The fsb speed"])
})

test("the copy of a hub's chat is found by the folder it has there, the one the lists show", () => {
  const store = open()
  const copy = ids("session")
  store.openSyncState(createSyncState, () => undefined)
  store.projectSync.ingest({ sessionId: copy, events: [], messages: [], create: { directory: "/p/local", title: "Copied", createdAt: 400 } })
  for (let n = 0; n < 3; n++) store.createSession({ id: ids("session"), title: `Newer ${n}`, directory: "/srv/orbit/other" })
  const db = new Database(path.join(opened[0]!.dir, "mendd.db"))
  db.query("INSERT INTO sync_sessions(session_id, role, hub_dir) VALUES (?, 'mirror', '/srv/orbit')").run(copy)
  db.close()
  expect(store.findSessions({ find: "orbit" })[0]).toBe(copy)
  expect(store.findSessions({ find: "local" })).toEqual([copy])
})

test("the words together in a folder come before titles that hold them apart, so a quoted phrase is found", () => {
  const store = open()
  const folder = ids("session")
  store.createSession({ id: folder, title: "Notes", directory: "/work/red blue" })
  const under = ids("session")
  store.createSession({ id: under, title: "Notes", directory: "/work/red blue/api" })
  for (let n = 0; n < 50; n++) store.createSession({ id: ids("session"), title: `Blue ${n} and red`, directory: "/p" })
  expect(store.findSessions({ find: "red blue" })).toHaveLength(52)
  expect(store.findSessions({ find: "red blue" }).slice(0, 2)).toEqual([folder, under])
})

test("every word of a long search counts, not only the first eight", () => {
  const store = open()
  store.createSession({ id: ids("session"), title: "one two three four five six seven eight nine", directory: "/p" })
  store.createSession({ id: ids("session"), title: "one two three four five six seven eight", directory: "/p" })
  expect(store.findSessions({ find: "one two three four five six seven eight nine" })).toHaveLength(1)
})

test("an accent written as a character of its own is an accent too", () => {
  const store = open()
  store.createSession({ id: ids("session"), title: "Cafe\u0301teria", directory: "/p" })
  store.createSession({ id: ids("session"), title: "Notes", directory: "/p/presentacio\u0301n" })
  const titles = (find: string) => store.listSessions({ find }).map((row) => row.title)
  expect(titles("cafeteria")).toEqual(["Cafe\u0301teria"])
  expect(titles("cafétería")).toEqual(["Cafe\u0301teria"])
  expect(titles("presentación")).toEqual(["Notes"])
})

test("the start of a word matches in capitals of any script", () => {
  const store = open()
  store.createSession({ id: ids("session"), title: "ΟΣΑ ΛΟΓΟΣ", directory: "/p" })
  for (const find of ["ΟΣ", "ος", "λογος", "ΛΟΓΟΣ"]) expect(store.listSessions({ find })).toHaveLength(1)
})

test("a vowel written as a mark is part of the word, in the store as in the terminal", () => {
  const store = open()
  store.createSession({ id: ids("session"), title: "किताब", directory: "/p" })
  expect(store.listSessions({ find: "किताब" })).toHaveLength(1)
  expect(store.listSessions({ find: "कतब" })).toEqual([])
  expect(store.findSessions({ find: "   " })).toEqual([])
})

test("the spaces inside a phrase count: the title that has them comes before those that do not", () => {
  const store = open()
  const spaced = ids("session")
  store.createSession({ id: spaced, title: "Notes on red  blue", directory: "/p" })
  for (let n = 0; n < 50; n++) store.createSession({ id: ids("session"), title: `red blue ${n}`, directory: "/p" })
  expect(store.findSessions({ find: "red  blue" })).toHaveLength(51)
  expect(store.findSessions({ find: "red  blue" })[0]).toBe(spaced)
  expect(store.findSessions({ find: " blue " })).toHaveLength(51)
})
