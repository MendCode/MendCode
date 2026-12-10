import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { sha256Hex } from "../../packages/upgrade/src/checksum"
import { TARGETS } from "./release"

/**
 * A release directory as the workflow downloads it: five small stand-in binaries, `release-index.json` and `SHA256SUMS` that agree.
 * `tamper` changes one binary after the checksums were written; `omit` leaves binaries out of the directory (not out of the sums).
 */
export function fakeRelease({ tag = "v1.2.3", repository = "MendCode/MendCode", tamper, omit = [] }: { tag?: string; repository?: string; tamper?: string; omit?: string[] } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "mendcode-packaging-"))
  const version = tag.slice(1)
  const channel = tag.includes("-beta.") ? "beta" : tag.includes("-nightly.") ? "nightly" : "stable"
  const assets = TARGETS.map((target) => {
    const name = `mendcode-${version}-${target}${target === "windows-x64" ? ".exe" : ""}`
    const bytes = new TextEncoder().encode(`#!/bin/sh\necho mendcode ${version} ${target}\n`)
    if (!omit.includes(name)) writeFileSync(path.join(dir, name), bytes)
    return { name, sha256: sha256Hex(bytes), size: bytes.byteLength }
  })
  const index = JSON.stringify({ formatVersion: 1, repository, tag, channel, schema: { version: 1, fingerprint: "1".repeat(64) }, assets }) + "\n"
  writeFileSync(path.join(dir, "release-index.json"), index)
  const sums = [...assets.map((asset) => `${asset.sha256}  ${asset.name}`), `${sha256Hex(new TextEncoder().encode(index))}  release-index.json`].sort((a, b) => a.slice(66) < b.slice(66) ? -1 : 1)
  writeFileSync(path.join(dir, "SHA256SUMS"), sums.join("\n") + "\n")
  if (tamper) writeFileSync(path.join(dir, tamper), "tampered")
  return { dir, version, assets, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}
