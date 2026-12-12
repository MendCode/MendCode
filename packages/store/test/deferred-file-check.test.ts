import { afterEach, expect, spyOn, test } from "bun:test"
import * as fs from "node:fs"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { openStore } from "../src"

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const tempDir = () => { const dir = mkdtempSync(path.join(tmpdir(), "mend-deferred-check-")); dirs.push(dir); return dir }
const sealed = (file: string) => readFileSync(file).subarray(0, 8).toString() === "MENDENC1"

test("a deferred open reads no blob header; checkFiles then converts a plain blob left in an encrypted store", async () => {
  const dir = tempDir()
  const store = openStore({ dir })
  const blob = store.putBlob(Buffer.from("attachment"), "text/plain")
  store.privacy.set(true)
  const file = store.blobPath(blob.sha256)
  expect(sealed(file)).toBe(true)
  store.close()
  // A plain copy of the same bytes, as an old interrupted conversion left it: the opening check is what finds it.
  writeFileSync(file, "attachment")

  const opens = spyOn(fs, "openSync")
  const reopened = openStore({ dir, deferFileCheck: true })
  try {
    expect(opens.mock.calls.some(([target]) => String(target) === file)).toBe(false)
    opens.mockRestore()
    expect(sealed(file)).toBe(false)
    expect(reopened.readBlob(blob.sha256).toString()).toBe("attachment")
    await reopened.privacy.checkFiles()
    expect(sealed(file)).toBe(true)
    expect(reopened.readBlob(blob.sha256).toString()).toBe("attachment")
  } finally { opens.mockRestore(); reopened.close() }
})

test("a deferred check of consistent files changes nothing and runs once", async () => {
  const dir = tempDir()
  const store = openStore({ dir })
  const blob = store.putBlob(Buffer.from("plain attachment"), "text/plain")
  const transcript = path.join(dir, "session-transcripts", "session.md")
  mkdirSync(path.dirname(transcript), { recursive: true })
  writeFileSync(transcript, "plain transcript")
  store.close()

  const reopened = openStore({ dir, deferFileCheck: true })
  try {
    const before = readFileSync(reopened.blobPath(blob.sha256))
    await reopened.privacy.checkFiles()
    await reopened.privacy.checkFiles()
    expect(readFileSync(reopened.blobPath(blob.sha256))).toEqual(before)
    expect(readFileSync(transcript, "utf8")).toBe("plain transcript")
    expect(reopened.privacy.status()).toMatchObject({ enabled: false, target: false, pending: 0, unreadable: [] })
  } finally { reopened.close() }
})

test("a deferred check finds a sealed transcript in a plain store", async () => {
  const dir = tempDir()
  const store = openStore({ dir })
  const transcript = path.join(dir, "session-transcripts", "session.md")
  mkdirSync(path.dirname(transcript), { recursive: true })
  writeFileSync(transcript, "transcript")
  store.privacy.set(true)
  const sealedBytes = readFileSync(transcript)
  store.privacy.set(false)
  store.close()
  writeFileSync(transcript, sealedBytes)

  const reopened = openStore({ dir, deferFileCheck: true })
  try {
    expect(sealed(transcript)).toBe(true)
    await reopened.privacy.checkFiles()
    expect(readFileSync(transcript, "utf8")).toBe("transcript")
  } finally { reopened.close() }
})

test("a deferred check that outlives its store stops without touching files", async () => {
  const dir = tempDir()
  const store = openStore({ dir })
  const blob = store.putBlob(Buffer.from("attachment"), "text/plain")
  store.privacy.set(true)
  const file = store.blobPath(blob.sha256)
  store.close()
  writeFileSync(file, "attachment")

  const reopened = openStore({ dir, deferFileCheck: true })
  const checking = reopened.privacy.checkFiles()
  reopened.close()
  await checking
  expect(readFileSync(file, "utf8")).toBe("attachment")
})

test("switching encryption while the deferred check runs leaves the conversion to the switch", async () => {
  const dir = tempDir()
  const store = openStore({ dir })
  const blob = store.putBlob(Buffer.from("attachment"), "text/plain")
  store.close()

  const reopened = openStore({ dir, deferFileCheck: true })
  try {
    const checking = reopened.privacy.checkFiles()
    reopened.privacy.set(true)
    await checking
    expect(sealed(reopened.blobPath(blob.sha256))).toBe(true)
    expect(reopened.privacy.status()).toMatchObject({ enabled: true, pending: 0 })
  } finally { reopened.close() }
})
