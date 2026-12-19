import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { sha256Hex } from "../../packages/upgrade/src/checksum"

/** The five release binaries, by the name each package manager's own vocabulary is derived from. */
export const TARGETS = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "windows-x64"] as const
export type Target = (typeof TARGETS)[number]

export type ReleaseAssetInfo = { target: Target; name: string; sha256: string; size: number; url: string; file: string }
export type ReleaseInfo = {
  repository: string
  tag: string
  /** The tag without its `v`: `1.2.3` or `1.2.3-beta.4`. */
  version: string
  /** `1.2.3` of `1.2.3-beta.4`. */
  base: string
  /** `beta.4` of `1.2.3-beta.4`; empty for a stable release. */
  prerelease: string
  channel: "stable" | "beta"
  assets: Record<Target, ReleaseAssetInfo>
}

const STABLE = /^v(\d{1,9}\.\d{1,9}\.\d{1,9})$/
const BETA = /^v(\d{1,9}\.\d{1,9}\.\d{1,9})-(beta\.\d{1,9})$/
const REPOSITORY = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/

const fail = (message: string): never => { throw new Error(`[PACKAGING]: ${message}`) }

/** `SHA256SUMS` as name → digest; a malformed or duplicated line refuses the whole file. */
export function parseSums(text: string) {
  const sums = new Map<string, string>()
  for (const line of text.split("\n")) {
    if (!line.trim()) continue
    const match = /^([a-f0-9]{64}) [ *]([^\s/\\]+)$/.exec(line)
    if (!match) fail(`malformed SHA256SUMS line: ${line}`)
    if (sums.has(match![2]!)) fail(`duplicate SHA256SUMS entry: ${match![2]}`)
    sums.set(match![2]!, match![1]!)
  }
  return sums
}

/**
 * A published release as the packages describe it, read from its `release-index.json` and `SHA256SUMS` in `directory`. Every binary
 * must be in both with the same digest; a binary whose file is in the directory too is hashed and must match. Only stable and beta
 * releases are packaged: nightly and dev builds stay on the installer.
 */
export function readRelease(directory: string, { requireBinaries = false }: { requireBinaries?: boolean } = {}): ReleaseInfo {
  const index = JSON.parse(readFileSync(path.join(directory, "release-index.json"), "utf8")) as { formatVersion?: number; repository?: string; tag?: string; channel?: string; assets?: Array<{ name: string; sha256: string; size: number }> }
  const sums = parseSums(readFileSync(path.join(directory, "SHA256SUMS"), "utf8"))
  if (index.formatVersion !== 1) fail("release-index.json has an unknown format")
  const { repository = "", tag = "" } = index
  if (!REPOSITORY.test(repository)) fail(`release-index.json names no repository: ${repository}`)
  const match = STABLE.exec(tag) ?? BETA.exec(tag)
  if (!match) fail(`only stable and beta releases are packaged, not ${tag}`)
  const channel = STABLE.test(tag) ? "stable" : "beta"
  if (index.channel !== channel) fail(`release-index.json says ${index.channel} for ${tag}`)
  if (sums.get("release-index.json") && sums.get("release-index.json") !== sha256Hex(readFileSync(path.join(directory, "release-index.json")))) fail("release-index.json does not match SHA256SUMS")
  const version = tag.slice(1)
  const assets = {} as Record<Target, ReleaseAssetInfo>
  for (const target of TARGETS) {
    const name = `mendcode-${version}-${target}${target === "windows-x64" ? ".exe" : ""}`
    const row = index.assets?.find((asset) => asset.name === name)
    if (!row) fail(`release-index.json lacks ${name}`)
    if (sums.get(name) !== row!.sha256) fail(`${name}: release-index.json and SHA256SUMS disagree`)
    const file = path.join(directory, name)
    if (existsSync(file)) {
      const bytes = readFileSync(file)
      if (sha256Hex(bytes) !== row!.sha256 || bytes.byteLength !== row!.size) fail(`${name} does not match SHA256SUMS`)
    } else if (requireBinaries) fail(`${name} is not in ${directory}`)
    assets[target] = { target, name, sha256: row!.sha256, size: row!.size, url: `https://github.com/${repository}/releases/download/${tag}/${name}`, file }
  }
  return { repository, tag, version, base: match![1]!, prerelease: match![2] ?? "", channel, assets }
}

/** Fills `{{NAME}}` placeholders; a placeholder without a value is a mistake in the template or the caller. */
export function render(template: string, values: Record<string, string>) {
  return template.replace(/\{\{([A-Z0-9_]+)\}\}/g, (_, name: string) => name in values ? values[name]! : fail(`no value for {{${name}}}`))
}

/** The values every template may use: the release, what MendCode is, and the URL and SHA256 of each binary (`URL_LINUX_X64`). */
export function releaseValues(release: ReleaseInfo): Record<string, string> {
  const values: Record<string, string> = { TAG: release.tag, VERSION: release.version, SUMMARY: ABOUT.summary, HOMEPAGE: ABOUT.homepage, LICENSE: ABOUT.license, MAINTAINER: ABOUT.maintainer }
  for (const asset of Object.values(release.assets)) {
    const key = asset.target.toUpperCase().replace("-", "_")
    values[`URL_${key}`] = asset.url
    values[`SHA_${key}`] = asset.sha256
    values[`SHA_${key}_UPPER`] = asset.sha256.toUpperCase()
  }
  return values
}

/** What a channel writes: text, or a release binary copied as it is. Paths are relative to the channel's output directory. */
export type Output = { text: string; mode?: number } | { copy: string; mode?: number }

/** One package manager. Each lives in scripts/packaging/channels/<name>.ts and default-exports this shape. */
export type PackagingChannel = {
  name: string
  /** True when the channel publishes beta releases too (npm under its `beta` tag, the .deb and .rpm on the release). */
  prereleases: boolean
  /** True when it ships the binaries themselves, not their URLs: they must be in the release directory. */
  needsBinaries: boolean
  generate(release: ReleaseInfo): Record<string, Output>
}

/** Reads a template under `packaging/`. */
export const template = (relative: string) => readFileSync(path.join(import.meta.dir, "../../packaging", relative), "utf8")

/** What every package says about MendCode. */
export const ABOUT = {
  /** Plain text without quotes, colons or a final period: it goes unescaped into Ruby, YAML, JSON and shell strings. */
  summary: "Coding-agent terminal whose sessions outlive the terminal",
  homepage: "https://github.com/MendCode/MendCode",
  license: "Apache-2.0",
  maintainer: "MendCode <https://github.com/MendCode/MendCode/issues>",
} as const
