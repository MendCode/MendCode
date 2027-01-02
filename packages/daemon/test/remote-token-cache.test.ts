import { afterEach, expect, setSystemTime, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { remoteTokens } from "../src/remote"

const dirs: string[] = []
afterEach(() => { setSystemTime(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const peerOf = (token: string, info: { name: string; readOnly: boolean; scope?: "sync" | "sync-run" | "bot" }) => ({ name: info.name, hash: createHash("sha256").update(token).digest("hex"), readOnly: info.readOnly, ...(info.scope ? { scope: info.scope } : {}) })

test("the token store is read again only when its file changed, and a revoked or expired token stops being active at once", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mend-token-cache-"))
  dirs.push(dir)
  const tokens = remoteTokens(dir)
  const kept = tokens.create({ name: "kept", sync: true })
  const gone = tokens.create({ name: "gone" })
  const short = tokens.create({ name: "short", expiresInMs: 60_000 })
  const keptPeer = peerOf(kept.token, kept)
  const gonePeer = peerOf(gone.token, gone)
  const shortPeer = peerOf(short.token, short)
  expect(tokens.active(keptPeer)).toBe(true)
  expect(tokens.active(keptPeer)).toBe(true)
  expect(tokens.active(gonePeer)).toBe(true)
  expect(tokens.active(shortPeer)).toBe(true)
  // The same file answers again, but a token's expiry is still judged at the time of the question.
  setSystemTime(new Date(Date.now() + 61_000))
  expect(tokens.active(shortPeer)).toBe(false)
  tokens.revoke("gone")
  expect(tokens.active(gonePeer)).toBe(false)
  expect(tokens.active(keptPeer)).toBe(true)
  // A token that is not the stored one (same name, another secret) is never active.
  expect(tokens.active({ ...keptPeer, hash: "0".repeat(64) })).toBe(false)
})
