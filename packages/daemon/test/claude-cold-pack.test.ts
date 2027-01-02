import { afterEach, expect, test } from "bun:test"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, openSync, closeSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createSealedFiles } from "../../store/src/sealed-file"
import { packClaudeSession, restoreClaudeSession } from "../src/claude-cold/pack"

const roots: string[] = []
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "claude-pack-"))
  roots.push(dir)
  const projectsDir = join(dir, "projects")
  const coldDir = join(dir, "cold")
  const options = { projectsDir, coldDir, externalId: "session-123" }
  const project = join(projectsDir, "project-one")
  mkdirSync(project, { recursive: true })
  const file = join(project, "session-123.jsonl")
  const archive = join(coldDir, "session-123.mzc")
  const bytes = Buffer.from('{"message":"repeatable message"}\n'.repeat(40000))
  writeFileSync(file, bytes, { mode: 0o600 })
  utimesSync(file, 1, 1)
  return { options, file, bytes, project, archive, dir }
}

test("long-window stream round trip includes duplicate projects, nested and empty files; refreshes expiry", async () => {
  const { options, file, project, bytes, archive } = fixture()
  const second = join(options.projectsDir, "project-two")
  const nested = join(project, options.externalId, "subagents", "tool-results")
  mkdirSync(second)
  mkdirSync(nested, { recursive: true })
  const other = join(second, "session-123.jsonl")
  const result = join(nested, "result")
  writeFileSync(other, "second")
  writeFileSync(result, Buffer.from([0, 255, 4]))
  writeFileSync(join(nested, "empty"), "")
  const packed = await packClaudeSession(options)
  expect(packed?.before).toBe(bytes.length + 9)
  expect(packed?.after).toBe(statSync(archive).size)
  for (const name of [file, other, result]) expect(existsSync(name)).toBe(false)
  const now = Date.now()
  expect(await restoreClaudeSession(options)).toBe(true)
  expect(readFileSync(file)).toEqual(bytes)
  expect(statSync(file).mode & 0o777).toBe(0o600)
  expect(statSync(file).mtimeMs).toBeGreaterThanOrEqual(now - 1000)
  expect(readFileSync(other, "utf8")).toBe("second")
  expect(readFileSync(result)).toEqual(Buffer.from([0, 255, 4]))
  expect(statSync(join(nested, "empty")).size).toBe(0)
  expect(await restoreClaudeSession(options)).toBe(false)
}, 30000)

test("a recent external edit vetoes packing and a different home cannot consume the archive", async () => {
  const { options, archive, file, dir, bytes } = fixture()
  expect(await packClaudeSession({ ...options, cutoff: 500 })).toBeUndefined()
  expect(readFileSync(file)).toEqual(bytes)
  await packClaudeSession({ ...options, cutoff: 2000 })
  const projectsDir = join(dir, "wrong")
  await expect(restoreClaudeSession({ ...options, projectsDir })).rejects.toThrow("CLAUDE_CONFIG_DIR")
  expect(existsSync(projectsDir)).toBe(false)
  expect(existsSync(archive)).toBe(true)
  expect(await restoreClaudeSession(options)).toBe(true)
  expect(readFileSync(file)).toEqual(bytes)
}, 30000)

test("sealed metadata and payload require the same blob key", async () => {
  const { options, dir, archive, file, bytes } = fixture()
  const privacy = { enabled: () => true, sealed: createSealedFiles(dir, "chats", () => false) }
  await packClaudeSession({ ...options, privacy })
  expect(readFileSync(archive).includes("project-one")).toBe(false)
  await expect(restoreClaudeSession(options)).rejects.toThrow("[COLD]:")
  expect(existsSync(file)).toBe(false)
  expect(await restoreClaudeSession({ ...options, privacy })).toBe(true)
  expect(readFileSync(file)).toEqual(bytes)
}, 30000)

test("a truncated index publishes no restored files", async () => {
  const { options, archive, file } = fixture()
  await packClaudeSession(options)
  truncateSync(archive, statSync(archive).size - 1)
  await expect(restoreClaudeSession(options)).rejects.toThrow("[COLD]:")
  expect(existsSync(file)).toBe(false)
  expect(existsSync(archive)).toBe(true)
}, 30000)

test("restore cannot clobber a newer transcript; identical interrupted restore resumes", async () => {
  const { options, archive, file, bytes } = fixture()
  await packClaudeSession(options)
  writeFileSync(file, "newer")
  await expect(restoreClaudeSession(options)).rejects.toThrow("[COLD]:")
  expect(readFileSync(file, "utf8")).toBe("newer")
  expect(existsSync(archive)).toBe(true)
  writeFileSync(file, bytes)
  expect(await restoreClaudeSession(options)).toBe(true)
}, 30000)

test("a conflicting subagent blocks publication of the main log even during recovery", async () => {
  const { options, archive, file, project, bytes } = fixture()
  const tree = join(project, options.externalId)
  mkdirSync(tree)
  const child = join(tree, "child.jsonl")
  writeFileSync(child, "old")
  await packClaudeSession(options)
  writeFileSync(child, "new")
  for (const pending of [false, true]) {
    if (pending) writeFileSync(`${archive}.pending`, "")
    await expect(restoreClaudeSession(options)).rejects.toThrow("conflict")
    expect(existsSync(file)).toBe(false)
    expect(readFileSync(child, "utf8")).toBe("new")
    expect(existsSync(archive)).toBe(true)
  }
  rmSync(child)
  expect(await restoreClaudeSession(options)).toBe(true)
  expect(readFileSync(file)).toEqual(bytes)
  expect(readFileSync(child, "utf8")).toBe("old")
}, 30000)

test("rejects symlinks and unsafe ids", async () => {
  const { options, project, file, bytes } = fixture()
  symlinkSync(project, join(project, options.externalId))
  await expect(packClaudeSession(options)).rejects.toThrow("[COLD]:")
  await expect(packClaudeSession({ ...options, externalId: "../outside" })).rejects.toThrow("[COLD]:")
  expect(readFileSync(file)).toEqual(bytes)
})

test("an open transcript is never evicted", async () => {
  const { options, file, bytes } = fixture()
  const fd = openSync(file, "a")
  try { await expect(packClaudeSession(options)).rejects.toThrow("[COLD]: open") }
  finally { closeSync(fd) }
  expect(readFileSync(file)).toEqual(bytes)
}, 30000)

test("last-minute append retains the source", async () => {
  const { options, file, bytes } = fixture()
  let changed = false
  await expect(packClaudeSession({ ...options, stillCold() {
    if (!changed) { appendFileSync(file, "extra"); changed = true }
    return true
  } })).rejects.toThrow("[COLD]:")
  expect(changed).toBe(true)
  expect(statSync(file).size).toBe(bytes.length + 5)
  expect(existsSync(join(options.coldDir, `${options.externalId}.mzc`))).toBe(false)
}, 30000)

test("an append to the renamed inode rolls back without losing the append", async () => {
  const { options, project, file, bytes, archive } = fixture()
  await expect(packClaudeSession({ ...options, stillCold() {
    const moved = readdirSync(project).find(name => name.endsWith(".aside"))
    if (moved) appendFileSync(join(project, moved), "late")
    return true
  } })).rejects.toThrow("[COLD]")
  expect(readFileSync(file)).toEqual(Buffer.concat([bytes, Buffer.from("late")]))
  expect(existsSync(archive)).toBe(false)
}, 30000)

test("interrupted retirement restores renamed files and fills missing files", async () => {
  const { options, project, file, bytes, archive } = fixture()
  await packClaudeSession(options)
  const nonce = readFileSync(archive).subarray(5, 41).toString()
  const hash = new Bun.CryptoHasher("sha256").update("project-one/session-123.jsonl").digest("hex")
  const moved = join(project, `.mzc-${nonce}-${hash}.aside`)
  writeFileSync(moved, bytes)
  writeFileSync(`${archive}.pending`, "")
  await packClaudeSession(options)
  expect(readFileSync(file)).toEqual(bytes)
  expect(existsSync(moved)).toBe(false)
  expect(existsSync(archive)).toBe(false)
}, 30000)

test("a changed aside cannot cause the only verified transcript to be discarded", async () => {
  const { options, project, file, bytes, archive } = fixture()
  await packClaudeSession(options)
  const nonce = readFileSync(archive).subarray(5, 41).toString()
  const hash = new Bun.CryptoHasher("sha256").update("project-one/session-123.jsonl").digest("hex")
  writeFileSync(join(project, `.mzc-${nonce}-${hash}.aside`), "truncated")
  writeFileSync(`${archive}.pending`, "")
  await expect(restoreClaudeSession(options)).rejects.toThrow("conflict")
  expect(readFileSync(file, "utf8")).toBe("truncated")
  expect(existsSync(archive)).toBe(true)
  writeFileSync(file, Buffer.concat([bytes, Buffer.from("append")]))
  expect(await restoreClaudeSession(options)).toBe(true)
  expect(readFileSync(file).subarray(bytes.length).toString()).toBe("append")
}, 30000)

test("lost acknowledgement after the last unlink restores the full session", async () => {
  const { options, file, bytes, archive } = fixture()
  await expect(packClaudeSession({ ...options, indexed: async () => false })).rejects.toThrow("did not confirm")
  expect(readFileSync(file)).toEqual(bytes)
  expect(existsSync(archive)).toBe(false)
}, 30000)

test("a cut between publishing and releasing the archive temporary is recoverable", async () => {
  const { linkSync } = await import("node:fs")
  const { options, file, bytes, archive } = fixture()
  await packClaudeSession(options)
  const nonce = readFileSync(archive).subarray(5, 41).toString()
  const twin = join(options.coldDir, `.${options.externalId}-${nonce}.tmp`)
  writeFileSync(file, bytes)
  writeFileSync(`${archive}.pending`, "")
  linkSync(archive, twin)
  await restoreClaudeSession(options)
  expect(readFileSync(file)).toEqual(bytes)
  expect(existsSync(twin)).toBe(false)
  expect(existsSync(archive)).toBe(false)
}, 30000)

test("a data directory reached through the old symlinked name restores, with nothing to restore and with an archive", async () => {
  const { options, file, bytes, dir } = fixture()
  const data = join(dir, "data")
  mkdirSync(data)
  symlinkSync(data, join(dir, "old-data"))
  const linked = { ...options, coldDir: join(dir, "old-data", "claude-cold") }
  expect(await restoreClaudeSession(linked)).toBe(false)
  await packClaudeSession(linked)
  expect(existsSync(file)).toBe(false)
  expect(await restoreClaudeSession(linked)).toBe(true)
  expect(readFileSync(file)).toEqual(bytes)
}, 30000)
