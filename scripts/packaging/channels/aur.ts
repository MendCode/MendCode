import { releaseValues, render, template, type PackagingChannel } from "../release"

/** `PKGBUILD` and `.SRCINFO` of the AUR package mendcode-bin: the Linux binaries by URL and SHA256, installed as /usr/bin/mendcode. */
const aur: PackagingChannel = {
  name: "aur",
  prereleases: false,
  needsBinaries: false,
  generate: (release) => {
    const values = releaseValues(release)
    return { PKGBUILD: { text: render(template("aur/PKGBUILD.tmpl"), values) }, ".SRCINFO": { text: render(template("aur/.SRCINFO.tmpl"), values) } }
  },
}
export default aur
