import { expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createIdFactory } from "@mendcode/protocol"
import { openStore } from "@mendcode/store"
import { createVirtualClock } from "@mendcode/kernel"
import { createColdStorage } from "../src/cold-storage"
import { claudeBeforeResume, tryPackClaude } from "../src/session-import-source"
import { requireSpace, thawStorage } from "../src/storage-thaw"

test("a resume cancels the pack but waits until the child has left the files alone", async () => {
  const order: string[] = []
  let exit!: () => void
  const exited = new Promise<void>(done => { exit = done })
  const running = tryPackClaude("cold-lock", async signal => {
    signal.addEventListener("abort", () => order.push("cancel"))
    await exited
    order.push("exit")
  })
  const opening = claudeBeforeResume(async () => { order.push("restore") })("cold-lock")
  expect(order).toEqual(["cancel"])
  expect(await tryPackClaude("cold-lock", async () => true)).toBeUndefined()
  exit()
  await Promise.all([running, opening])
  expect(order).toEqual(["cancel", "exit", "restore"])
})

test("thaw checks space, respects the writer lock and leaves readable history after reopen", async () => {
  expect(() => requireSpace(1024, 2048)).toThrow("[COLD]")
  const dir = mkdtempSync(join(tmpdir(), "mend-thaw-"))
  const id = createIdFactory()("session")
  const messages = Array.from({ length: 12 }, (_, i) => ({ role: "user", content: Array.from({ length: 120 }, (_, j) => `line ${j * 913}`).join("\n") + i }))
  try {
    const store = openStore({ dir })
    try {
      store.createSession({ id, directory: dir, title: "sleep" })
      store.engineMessages.save(id, "native", messages)
      expect((await store.cold.pack(id, {})).rows).toBe(0)
      store.settings.set({ coldAfterDays: 3 })
      await store.cold.pack(id, { isCold: () => true, allow: async () => true })
      expect(await store.cold.textBytes()).toBeGreaterThan(0)
      expect(store.engineMessages.load(id, "native")).toEqual(messages)
      await expect(thawStorage(dir)).rejects.toThrow()
    } finally { store.close() }
    expect((await thawStorage(dir)).messages).toBeGreaterThan(0)
    const reopened = openStore({ dir })
    try {
      expect(reopened.settings.get().coldAfterDays).toBeUndefined()
      expect(reopened.engineMessages.load(id, "native")).toEqual(messages)
      expect(await reopened.cold.textBytes()).toBe(0)
    } finally { reopened.close() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("thaw verifies a previously restored image and repairs the legacy attachment EOF", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mend-image-eof-"))
  const id = createIdFactory()("session")
  const original = Buffer.from("old")
  const restored = Buffer.from("longer representation")
  const hash = (data: Buffer) => new Bun.CryptoHasher("sha256").update(data).digest("hex")
  const sha = hash(original)
  const file = join(dir, "blobs", sha.slice(0, 2), sha)
  try {
    const store = openStore({ dir })
    try {
      store.createSession({ id, directory: dir, title: "image" })
      store.refBlob(store.putBlob(original, "image/png"), id)
    } finally { store.close() }
    const body = `${sha}:${original.length}:${hash(restored)}:${restored.length}:${"a".repeat(64)}`
    writeFileSync(`${file}.mzi.info`, `${body}:${hash(Buffer.from(body))}`)
    writeFileSync(file, restored.subarray(0, 2))
    await expect(thawStorage(dir)).rejects.toThrow("authentication")
    writeFileSync(file, restored)
    await thawStorage(dir)
    const reopened = openStore({ dir })
    try {
      expect(reopened.sessionBlob(id, sha)?.bytes).toBe(restored.length)
      expect(reopened.readBlob(sha)).toEqual(restored)
      expect(reopened.blobStored(sha, original.length, true)).toBe(false)
      reopened.putBlob(original, "image/png")
      expect(reopened.sessionBlob(id, sha)?.bytes).toBe(original.length)
      expect(reopened.blobStored(sha, original.length, true)).toBe(true)
    } finally { reopened.close() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("thaw refuses a database-only backup instead of forgetting its missing images", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mend-cold-backup-"))
  try {
    const store = openStore({ dir })
    try { store.cold.record("image", "a".repeat(64), "chat", { before: 999, after: 123 }) }
    finally { store.close() }
    await expect(thawStorage(dir)).rejects.toThrow("missing image")
    const reopened = openStore({ dir })
    try { expect(reopened.cold.report(3).packedImages).toBe(1) }
    finally { reopened.close() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("fork, append, parent deletion and undo survive collection and offline thaw", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mend-cold-fork-"))
  const ids = createIdFactory(), parent = ids("session"), child = ids("session")
  const lines = Array.from({ length: 120 }, (_, j) => `line ${j * 913}`).join("\n")
  const history = Array.from({ length: 12 }, (_, i) => ({ role: "user", content: lines + i }))
  try {
    const store = openStore({ dir })
    try {
      for (const id of [parent, child]) store.createSession({ id, directory: dir, title: "fork" })
      store.engineMessages.save(parent, "native", history)
      store.settings.set({ coldAfterDays: 3 })
      await store.cold.pack(parent, {})
      expect(await store.cold.textBytes()).toBeGreaterThan(0)
      store.copyConversation(parent, child)
      store.deleteSession(parent)
      history.push({ role: "user", content: "new" })
      store.engineMessages.save(child, "native", history)
      store.rewindTurns({ sessionId: child, turnIds: [], cuts: { native: 3 } })
      store.collectBlobs()
      expect(store.engineMessages.load(child, "native")).toEqual(history.slice(0, 3))
    } finally { store.close() }
    await thawStorage(dir)
    const reopened = openStore({ dir })
    try {
      expect(await reopened.cold.textBytes()).toBe(0)
      reopened.restoreTurns({ sessionId: child })
      expect(reopened.engineMessages.load(child, "native")).toEqual(history)
    } finally { reopened.close() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("the real worker compresses while the parent holds the sole writer lock", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mend-worker-"))
  const store = openStore({ dir, now: () => 1 })
  store.settings.set({ coldAfterDays: 3 })
  const clock = createVirtualClock(10 * 86400000)
  const warnings: string[] = []
  const scheduler = createColdStorage({ clock, dir, projectsDir: "", store, delayMs: 1,
    typing: () => false, held: () => false, busy: () => false, coldAfterDays: () => 3,
    safe: async () => true, warn: message => { warnings.push(message) },
  })
  try {
    const id = createIdFactory()("session")
    store.createSession({ id, directory: dir, title: "worker" })
    const lines = Array.from({ length: 200 }, (_, j) => `line ${j * 117}`).join("\n")
    const messages = Array.from({ length: 8 }, (_, i) => ({ role: "user", content: lines + i }))
    store.engineMessages.save(id, "native", messages)
    clock.advance(1)
    const deadline = Date.now() + 15000
    while (scheduler.active && Date.now() < deadline) await Bun.sleep(10)
    expect(scheduler.active).toBe(false)
    expect(warnings).toEqual([])
    expect(store.cold.report(3).sessions).toBe(1)
    expect(store.engineMessages.load(id, "native")).toEqual(messages)
    await store.cold.thaw(id)
    expect(await store.cold.textBytes()).toBe(0)
    expect(store.engineMessages.load(id, "native")).toEqual(messages)
  } finally {
    await scheduler.dispose()
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 30000)

test("compaction drops the savings counted for the history it replaced, and pending follows the packer's rule", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mend-cold-counters-"))
  let time = 1
  const store = openStore({ dir, now: () => time })
  try {
    const ids = createIdFactory(), id = ids("session"), other = ids("session"), drafted = ids("session")
    for (const session of [id, other, drafted]) store.createSession({ id: session, directory: dir, title: "counted" })
    store.cold.record("text", id, id, { before: 1000, after: 100 })
    store.engineMessages.replace(id, "native", [{ role: "user", content: "summary" }])
    expect(store.cold.report(3)).toMatchObject({ sessions: 0, beforeBytes: 0 })
    for (const [session, external] of [[drafted, "edited"], [id, "shared"], [other, "shared"]] as const) store.engineBindings.set(session, "claude", external)
    time = 10 * 86400000
    store.drafts.set(drafted, "still typing", [])
    store.drafts.set(other, "still typing", [])
    expect(store.cold.report(3).pendingClaudeSessions).toBe(0)
    time = 20 * 86400000
    expect(store.cold.report(3).pendingClaudeSessions).toBe(2)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a Claude journal that cannot be recovered does not stop the packing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mend-worker-"))
  const store = openStore({ dir, now: () => 1 })
  store.settings.set({ coldAfterDays: 3 })
  mkdirSync(join(dir, "claude-cold"), { recursive: true })
  mkdirSync(join(dir, "projects"))
  writeFileSync(join(dir, "claude-cold", "broken.mzc"), "not an archive")
  writeFileSync(join(dir, "claude-cold", "broken.mzc.pending"), "not a journal")
  const clock = createVirtualClock(10 * 86400000)
  const warnings: string[] = []
  const scheduler = createColdStorage({ clock, dir, projectsDir: join(dir, "projects"), store, delayMs: 1, againMs: 1,
    typing: () => false, held: () => false, busy: () => false, coldAfterDays: () => 3,
    safe: async () => true, warn: message => { warnings.push(message) },
  })
  try {
    const id = createIdFactory()("session")
    store.createSession({ id, directory: dir, title: "worker" })
    const lines = Array.from({ length: 200 }, (_, j) => `line ${j * 117}`).join("\n")
    store.engineMessages.save(id, "native", Array.from({ length: 8 }, (_, i) => ({ role: "user", content: lines + i })))
    const deadline = Date.now() + 15000
    while (store.cold.report(3).sessions === 0 && Date.now() < deadline) {
      clock.advance(1)
      await Bun.sleep(10)
    }
    expect(store.cold.report(3).sessions).toBe(1)
    expect(warnings[0]).toContain("[COLD]")
    expect(existsSync(join(dir, "claude-cold", "broken.mzc.pending"))).toBe(true)
    // Each finished sweep gives the journal one more try, without a restart.
    const tried = warnings.length, again = Date.now() + 12000
    while (warnings.length === tried && Date.now() < again) {
      clock.advance(86400000)
      await Bun.sleep(50)
    }
    expect(warnings.length).toBeGreaterThan(tried)
  } finally {
    await scheduler.dispose()
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 30000)

test("thaw accepts the data folder through a link", async () => {
  const base = mkdtempSync(join(tmpdir(), "mend-thaw-link-"))
  try {
    mkdirSync(join(base, "data"))
    openStore({ dir: join(base, "data") }).close()
    symlinkSync(join(base, "data"), join(base, "alias"), "junction")
    expect(await thawStorage(join(base, "alias"))).toMatchObject({ images: 0, claude: 0 })
  } finally { rmSync(base, { recursive: true, force: true }) }
})
