import { afterEach, describe, expect, test } from "bun:test"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fakeRelease } from "./fixture"
import { channelNames, generate } from "./generate"
import { parseSums, readRelease, render } from "./release"

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function release(options: Parameters<typeof fakeRelease>[0] = {}) {
  const made = fakeRelease(options)
  cleanups.push(made.cleanup)
  return made
}

function outDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "mendcode-packaging-out-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function generated(channel: string, options: Parameters<typeof fakeRelease>[0] = {}) {
  const made = release(options)
  const out = outDir()
  const files = await generate({ channel, releaseDir: made.dir, outDir: out })
  const text = (file: string) => readFileSync(path.join(out, file), "utf8")
  return { ...made, out, files, text, sha: (target: string) => made.assets.find((asset) => asset.name.includes(target))!.sha256 }
}

const url = (version: string, target: string) => `https://github.com/MendCode/MendCode/releases/download/v${version}/mendcode-${version}-${target}`

describe("the release a package is made from", () => {
  test("reads the version, the channel and each binary's URL and SHA256 when the index and SHA256SUMS agree", () => {
    const made = release({ tag: "v1.2.3-beta.4" })
    const info = readRelease(made.dir, { requireBinaries: true })
    expect(info).toMatchObject({ tag: "v1.2.3-beta.4", version: "1.2.3-beta.4", base: "1.2.3", prerelease: "beta.4", channel: "beta", repository: "MendCode/MendCode" })
    expect(info.assets["windows-x64"]).toMatchObject({ name: "mendcode-1.2.3-beta.4-windows-x64.exe", url: url("1.2.3-beta.4", "windows-x64.exe"), sha256: made.assets[4]!.sha256 })
  })

  test("refuses a binary whose bytes do not match SHA256SUMS", () => {
    const made = release({ tamper: "mendcode-1.2.3-linux-x64" })
    expect(() => readRelease(made.dir)).toThrow("mendcode-1.2.3-linux-x64 does not match SHA256SUMS")
  })

  test("refuses an index and SHA256SUMS that disagree, and a changed index", () => {
    const made = release()
    const sums = readFileSync(path.join(made.dir, "SHA256SUMS"), "utf8")
    writeFileSync(path.join(made.dir, "SHA256SUMS"), sums.replace(made.assets[0]!.sha256, "0".repeat(64)))
    expect(() => readRelease(made.dir)).toThrow("release-index.json and SHA256SUMS disagree")
    writeFileSync(path.join(made.dir, "SHA256SUMS"), sums)
    writeFileSync(path.join(made.dir, "release-index.json"), readFileSync(path.join(made.dir, "release-index.json"), "utf8") + " ")
    expect(() => readRelease(made.dir)).toThrow("release-index.json does not match SHA256SUMS")
  })

  test("packages only stable and beta releases, and needs the binaries only when asked", () => {
    expect(() => readRelease(release({ tag: "v1.2.3-nightly.20261210.4" }).dir)).toThrow("only stable and beta releases are packaged")
    const made = release({ omit: ["mendcode-1.2.3-darwin-x64"] })
    expect(readRelease(made.dir).assets["darwin-x64"].sha256).toBe(made.assets[1]!.sha256)
    expect(() => readRelease(made.dir, { requireBinaries: true })).toThrow("mendcode-1.2.3-darwin-x64 is not in")
  })

  test("SHA256SUMS lines must be well formed and unique; templates must have every value", () => {
    expect(() => parseSums("abc  file\n")).toThrow("malformed")
    const line = `${"a".repeat(64)}  file`
    expect(() => parseSums(`${line}\n${line}\n`)).toThrow("duplicate")
    expect(() => render("{{MISSING}}", {})).toThrow("no value for {{MISSING}}")
  })
})

describe("each package manager's files", () => {
  test("the channels are the files in channels/, and an unknown one is refused", async () => {
    expect(channelNames()).toEqual(["aur", "homebrew", "nfpm", "nix", "npm", "scoop", "winget"])
    await expect(generated("snap")).rejects.toThrow("unknown channel snap")
  })

  test("stable-only channels refuse a beta; npm and the Linux packages take it", async () => {
    for (const channel of ["homebrew", "scoop", "winget", "aur", "nix"]) await expect(generated(channel, { tag: "v1.2.3-beta.1" })).rejects.toThrow(`${channel} publishes stable releases only`)
    expect((await generated("npm", { tag: "v1.2.3-beta.1" })).files).toContain("mendcode/package.json")
    expect((await generated("nfpm", { tag: "v1.2.3-beta.1" })).files).toEqual(["amd64.yaml", "arm64.yaml"])
  })

  test("Homebrew: one formula with the URL and SHA256 of each macOS and Linux binary under its OS and CPU", async () => {
    const out = await generated("homebrew")
    const formula = out.text("Formula/mendcode.rb")
    expect(out.files).toEqual(["Formula/mendcode.rb"])
    expect(formula).toContain('version "1.2.3"')
    for (const [block, target] of [["on_macos", "darwin-arm64"], ["on_macos", "darwin-x64"], ["on_linux", "linux-arm64"], ["on_linux", "linux-x64"]] as const) {
      const section = formula.slice(formula.indexOf(block))
      expect(section).toContain(`url "${url("1.2.3", target)}"\n      sha256 "${out.sha(target)}"`)
    }
    expect(formula).not.toContain("windows")
    expect(formula).not.toContain("{{")
  })

  test("Scoop: valid JSON with the Windows binary's URL and hash, and autoupdate from SHA256SUMS", async () => {
    const out = await generated("scoop")
    const manifest = JSON.parse(out.text("bucket/mendcode.json"))
    expect(manifest).toMatchObject({ version: "1.2.3", bin: "mendcode.exe", license: "Apache-2.0", architecture: { "64bit": { url: `${url("1.2.3", "windows-x64.exe")}#/mendcode.exe`, hash: out.sha("windows-x64") } } })
    expect(manifest.autoupdate.architecture["64bit"].hash.url).toBe("$baseurl/SHA256SUMS")
  })

  test("winget: the three manifests in winget-pkgs' layout, a portable installer with the upper-case SHA256", async () => {
    const out = await generated("winget")
    const dir = "manifests/m/MendCode/MendCode/1.2.3"
    expect(out.files).toEqual([`${dir}/MendCode.MendCode.yaml`, `${dir}/MendCode.MendCode.installer.yaml`, `${dir}/MendCode.MendCode.locale.en-US.yaml`])
    const installer = Bun.YAML.parse(out.text(`${dir}/MendCode.MendCode.installer.yaml`)) as Record<string, unknown>
    expect(installer).toMatchObject({ PackageIdentifier: "MendCode.MendCode", PackageVersion: "1.2.3", InstallerType: "portable", Commands: ["mendcode"], Installers: [{ Architecture: "x64", InstallerUrl: url("1.2.3", "windows-x64.exe"), InstallerSha256: out.sha("windows-x64").toUpperCase() }] })
    const locale = Bun.YAML.parse(out.text(`${dir}/MendCode.MendCode.locale.en-US.yaml`)) as Record<string, unknown>
    expect(locale).toMatchObject({ PackageVersion: "1.2.3", License: "Apache-2.0", ReleaseNotesUrl: "https://github.com/MendCode/MendCode/releases/tag/v1.2.3" })
    for (const file of out.files) expect(Bun.YAML.parse(out.text(file))).toMatchObject({ ManifestVersion: "1.6.0" })
  })

  test("AUR: a PKGBUILD that parses, never strips, and whose .SRCINFO names the same sources and sums", async () => {
    const out = await generated("aur")
    const pkgbuild = out.text("PKGBUILD")
    const srcinfo = out.text(".SRCINFO")
    expect(pkgbuild).toContain("pkgver=1.2.3\n")
    expect(pkgbuild).toContain("options=('!strip' '!debug')")
    for (const [arch, target] of [["x86_64", "linux-x64"], ["aarch64", "linux-arm64"]] as const) {
      expect(pkgbuild).toContain(`source_${arch}=("mendcode-1.2.3-${target}::${url("1.2.3", target)}")`)
      expect(pkgbuild).toContain(`sha256sums_${arch}=('${out.sha(target)}')`)
      expect(srcinfo).toContain(`\tsource_${arch} = mendcode-1.2.3-${target}::${url("1.2.3", target)}\n\tsha256sums_${arch} = ${out.sha(target)}\n`)
    }
    const parsed = Bun.spawnSync(["bash", "-n"], { stdin: new TextEncoder().encode(pkgbuild), stderr: "pipe" })
    expect({ code: parsed.exitCode, stderr: parsed.stderr.toString() }).toEqual({ code: 0, stderr: "" })
  })

  test("Nix: the flake and package as they are in packaging/nix, and sources.json mapping each Nix system to its binary", async () => {
    const out = await generated("nix")
    expect(out.text("flake.nix")).toBe(readFileSync(path.join(import.meta.dir, "../../packaging/nix/flake.nix"), "utf8"))
    const sources = JSON.parse(out.text("sources.json"))
    expect(sources.version).toBe("1.2.3")
    expect(sources.binaries).toEqual({
      "aarch64-darwin": { url: url("1.2.3", "darwin-arm64"), sha256: out.sha("darwin-arm64") },
      "x86_64-darwin": { url: url("1.2.3", "darwin-x64"), sha256: out.sha("darwin-x64") },
      "x86_64-linux": { url: url("1.2.3", "linux-x64"), sha256: out.sha("linux-x64") },
      "aarch64-linux": { url: url("1.2.3", "linux-arm64"), sha256: out.sha("linux-arm64") },
    })
  })

  test("nfpm: one config per Linux binary, naming the verified file, a beta as version plus prerelease", async () => {
    const out = await generated("nfpm", { tag: "v1.2.3-beta.4" })
    for (const [arch, target] of [["amd64", "linux-x64"], ["arm64", "linux-arm64"]] as const) {
      const config = Bun.YAML.parse(out.text(`${arch}.yaml`)) as { arch: string; version: string; prerelease: string; contents: Array<{ src: string; dst: string }> }
      expect(config).toMatchObject({ arch, version: "1.2.3", prerelease: "beta.4", contents: [{ src: path.join(out.dir, `mendcode-1.2.3-beta.4-${target}`), dst: "/usr/bin/mendcode" }] })
    }
    expect((Bun.YAML.parse((await generated("nfpm")).text("amd64.yaml")) as { prerelease: string }).prerelease).toBe("")
  })

  test("npm: a launcher whose optional dependencies are the five platform packages, each carrying its binary byte for byte", async () => {
    const out = await generated("npm")
    const launcher = JSON.parse(out.text("mendcode/package.json"))
    expect(launcher).toMatchObject({ name: "mendcode", version: "1.2.3", bin: { mendcode: "bin/mendcode" }, scripts: { postinstall: "node install.js" } })
    expect(launcher.optionalDependencies).toEqual({ "@mendcode/cli-darwin-arm64": "1.2.3", "@mendcode/cli-darwin-x64": "1.2.3", "@mendcode/cli-linux-x64": "1.2.3", "@mendcode/cli-linux-arm64": "1.2.3", "@mendcode/cli-windows-x64": "1.2.3" })
    expect(statSync(path.join(out.out, "mendcode/bin/mendcode")).mode & 0o777).toBe(0o755)
    for (const asset of out.assets) {
      const target = asset.name.replace("mendcode-1.2.3-", "").replace(".exe", "")
      const pkg = JSON.parse(out.text(`cli-${target}/package.json`))
      const binary = `bin/mendcode${target === "windows-x64" ? ".exe" : ""}`
      expect(pkg).toMatchObject({ name: `@mendcode/cli-${target}`, version: "1.2.3", files: [binary] })
      expect(pkg.libc).toEqual(target.startsWith("linux") ? ["glibc"] : undefined)
      expect(readFileSync(path.join(out.out, `cli-${target}`, binary))).toEqual(readFileSync(path.join(out.dir, asset.name)))
      expect(statSync(path.join(out.out, `cli-${target}`, binary)).mode & 0o777).toBe(0o755)
    }
  })
})

describe("the npm launcher", () => {
  const hostTarget = `${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`
  const node = Bun.which("node")

  /** A global npm install as npm lays it out: the launcher and this machine's platform package side by side in node_modules. */
  async function installed() {
    const out = await generated("npm")
    const root = path.join(out.out, "prefix", "node_modules")
    mkdirSync(path.join(root, "@mendcode"), { recursive: true })
    cpSync(path.join(out.out, "mendcode"), path.join(root, "mendcode"), { recursive: true })
    cpSync(path.join(out.out, `cli-${hostTarget}`), path.join(root, "@mendcode", `cli-${hostTarget}`), { recursive: true })
    return { root, launcher: path.join(root, "mendcode", "bin", "mendcode"), binary: path.join(root, "@mendcode", `cli-${hostTarget}`, "bin", "mendcode") }
  }

  test.skipIf(!node || process.platform === "win32")("passes arguments, output and the exit code through the platform binary", async () => {
    const { launcher, binary } = await installed()
    writeFileSync(binary, '#!/bin/sh\necho "args: $*"\nexit 7\n')
    const run = Bun.spawnSync([node!, launcher, "--version", "two words"], { stdout: "pipe", stderr: "pipe" })
    expect({ code: run.exitCode, out: run.stdout.toString() }).toEqual({ code: 7, out: "args: --version two words\n" })
  })

  test.skipIf(!node || process.platform === "win32")("the install script puts the binary itself in place of the launcher, so no node runs in between", async () => {
    const { root, launcher, binary } = await installed()
    const run = Bun.spawnSync([node!, path.join(root, "mendcode", "install.js")], { stdout: "pipe", stderr: "pipe" })
    expect(run.exitCode).toBe(0)
    expect(statSync(launcher).ino).toBe(statSync(binary).ino)
    expect(Bun.spawnSync([launcher], { stdout: "pipe" }).stdout.toString()).toBe(`mendcode 1.2.3 ${hostTarget}\n`)
  })

  test.skipIf(!node || process.platform === "win32")("without the platform package it says how to fix it, and the install script still succeeds", async () => {
    const { root, launcher } = await installed()
    rmSync(path.join(root, "@mendcode"), { recursive: true })
    const run = Bun.spawnSync([node!, launcher], { stdout: "pipe", stderr: "pipe" })
    expect(run.exitCode).toBe(1)
    expect(run.stderr.toString()).toContain(`could not find @mendcode/cli-${hostTarget}`)
    expect(Bun.spawnSync([node!, path.join(root, "mendcode", "install.js")]).exitCode).toBe(0)
    expect(readFileSync(launcher, "utf8")).toStartWith("#!/usr/bin/env node")
  })
})
