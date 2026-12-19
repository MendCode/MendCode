import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { readRelease, type PackagingChannel } from "./release"

/**
 * Writes one package manager's files for a published release.
 *
 * usage: bun scripts/packaging/generate.ts <channel> --release <dir> --out <dir>
 *
 * `--release` holds the release's `release-index.json` and `SHA256SUMS` (whose signature the workflow verified first) and, for the
 * channels that ship the binaries themselves (npm, nfpm), the binaries. The channels are the files in `channels/`: adding a package
 * manager is adding a file there.
 */
const CHANNELS_DIR = path.join(import.meta.dir, "channels")

export const channelNames = () => readdirSync(CHANNELS_DIR).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts")).map((name) => name.slice(0, -3)).sort()

export async function loadChannel(name: string): Promise<PackagingChannel> {
  if (!channelNames().includes(name)) throw new Error(`[PACKAGING]: unknown channel ${name} (known: ${channelNames().join(", ")})`)
  return (await import(path.join(CHANNELS_DIR, `${name}.ts`))).default as PackagingChannel
}

/** Generates `channel` for the release in `releaseDir` into `outDir`, which is emptied first. Returns the paths written. */
export async function generate({ channel: name, releaseDir, outDir }: { channel: string; releaseDir: string; outDir: string }) {
  const channel = await loadChannel(name)
  const release = readRelease(releaseDir, { requireBinaries: channel.needsBinaries })
  if (release.channel !== "stable" && !channel.prereleases) throw new Error(`[PACKAGING]: ${name} publishes stable releases only, not ${release.tag}`)
  rmSync(outDir, { recursive: true, force: true })
  const written: string[] = []
  for (const [relative, output] of Object.entries(channel.generate(release))) {
    if (path.isAbsolute(relative) || relative.split(/[\\/]/).includes("..")) throw new Error(`[PACKAGING]: ${name} wrote outside its directory: ${relative}`)
    const file = path.join(outDir, relative)
    mkdirSync(path.dirname(file), { recursive: true })
    if ("copy" in output) copyFileSync(output.copy, file)
    else writeFileSync(file, output.text)
    if (output.mode !== undefined) chmodSync(file, output.mode)
    written.push(relative)
  }
  return written
}

if (import.meta.main) {
  const [name, ...rest] = process.argv.slice(2)
  const flag = (flagName: string) => {
    const at = rest.indexOf(flagName)
    return at >= 0 ? rest[at + 1] : undefined
  }
  const releaseDir = flag("--release")
  const outDir = flag("--out")
  if (!name || !releaseDir || !outDir) throw new Error(`usage: bun scripts/packaging/generate.ts <${channelNames().join("|")}> --release <dir> --out <dir>`)
  if (!existsSync(releaseDir)) throw new Error(`[PACKAGING]: no release directory ${releaseDir}`)
  for (const file of await generate({ channel: name, releaseDir: path.resolve(releaseDir), outDir: path.resolve(outDir) })) console.log(path.join(outDir, file))
}
