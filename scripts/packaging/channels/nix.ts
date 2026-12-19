import { ABOUT, template, type PackagingChannel } from "../release"

const SYSTEMS = { "aarch64-darwin": "darwin-arm64", "x86_64-darwin": "darwin-x64", "x86_64-linux": "linux-x64", "aarch64-linux": "linux-arm64" } as const

/** The flake for MendCode/nix: `flake.nix` and `package.nix` as they are in packaging/nix, and this release's `sources.json`. */
const nix: PackagingChannel = {
  name: "nix",
  prereleases: false,
  needsBinaries: false,
  generate: (release) => {
    const binaries = Object.fromEntries(Object.entries(SYSTEMS).map(([system, target]) => [system, { url: release.assets[target].url, sha256: release.assets[target].sha256 }]))
    const sources = { version: release.version, tag: release.tag, summary: ABOUT.summary, homepage: ABOUT.homepage, binaries }
    return {
      "flake.nix": { text: template("nix/flake.nix") },
      "package.nix": { text: template("nix/package.nix") },
      "sources.json": { text: JSON.stringify(sources, null, 2) + "\n" },
    }
  },
}
export default nix
