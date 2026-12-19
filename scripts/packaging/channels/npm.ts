import path from "node:path"
import { releaseValues, render, template, TARGETS, type Output, type PackagingChannel, type Target } from "../release"

/** npm's `os`/`cpu` for each release binary; the Linux binaries need glibc, so a musl system (Alpine) is not offered them. */
const PLATFORMS: Record<Target, { os: string; cpu: string; libc?: string }> = {
  "darwin-arm64": { os: "darwin", cpu: "arm64" },
  "darwin-x64": { os: "darwin", cpu: "x64" },
  "linux-x64": { os: "linux", cpu: "x64", libc: "glibc" },
  "linux-arm64": { os: "linux", cpu: "arm64", libc: "glibc" },
  "windows-x64": { os: "win32", cpu: "x64" },
}
export const platformPackage = (target: Target) => `@mendcode/cli-${target}`
const LAUNCHER = path.join(import.meta.dir, "../../../packaging/npm/launcher")
const LAUNCHER_FILES = ["bin/mendcode", "install.js", "platform.js", "README.md"]

/**
 * The esbuild layout: `mendcode` is a small launcher whose optional dependencies are one package per platform, each carrying that
 * platform's release binary byte for byte. npm installs only the one that matches the machine; nothing is downloaded at install.
 * Output: `mendcode/` and `cli-<target>/`, each ready for `npm publish` (the platform packages first).
 */
const npm: PackagingChannel = {
  name: "npm",
  prereleases: true,
  needsBinaries: true,
  generate: (release) => {
    const values = releaseValues(release)
    const files: Record<string, Output> = {}
    for (const target of TARGETS) {
      const { os, cpu, libc } = PLATFORMS[target]
      const binary = `mendcode${os === "win32" ? ".exe" : ""}`
      const text = render(template("npm/platform/package.json.tmpl"), { ...values, NAME: platformPackage(target), TARGET: target, OS: os, CPU: cpu, BINARY: binary, LIBC: libc ? `\n  "libc": ["${libc}"],` : "" })
      JSON.parse(text)
      files[`cli-${target}/package.json`] = { text }
      files[`cli-${target}/bin/${binary}`] = { copy: release.assets[target].file, mode: 0o755 }
    }
    const optional = Object.fromEntries(TARGETS.map((target) => [platformPackage(target), release.version]))
    const manifest = render(template("npm/launcher/package.json.tmpl"), { ...values, OPTIONAL_DEPENDENCIES: JSON.stringify(optional, null, 4).replace(/\n}$/, "\n  }") })
    JSON.parse(manifest)
    files["mendcode/package.json"] = { text: manifest }
    for (const name of LAUNCHER_FILES) files[`mendcode/${name}`] = { copy: path.join(LAUNCHER, name), mode: name === "bin/mendcode" ? 0o755 : 0o644 }
    return files
  },
}
export default npm
