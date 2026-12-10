import { releaseValues, render, template, type PackagingChannel } from "../release"

/** nfpm's names for the two Linux binaries; it turns `amd64`/`arm64` into each format's own (`x86_64`, `aarch64` for rpm). */
const ARCHES = { "linux-x64": "amd64", "linux-arm64": "arm64" } as const

/**
 * One nfpm config per Linux binary, for the .deb and .rpm attached to every stable and beta release. Each names the verified binary
 * where it lies in the release directory; a beta's version becomes `1.2.3~beta.4`, which apt and dnf order before `1.2.3`.
 */
const nfpm: PackagingChannel = {
  name: "nfpm",
  prereleases: true,
  needsBinaries: true,
  generate: (release) => Object.fromEntries(Object.entries(ARCHES).map(([target, arch]) => {
    const asset = release.assets[target as keyof typeof ARCHES]
    const text = render(template("nfpm/nfpm.yaml.tmpl"), { ...releaseValues(release), TARGET: target, ARCH: arch, BASE_VERSION: release.base, PRERELEASE: release.prerelease, BINARY: JSON.stringify(asset.file) })
    Bun.YAML.parse(text)
    return [`${arch}.yaml`, { text }]
  })),
}
export default nfpm
