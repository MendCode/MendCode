import { releaseValues, render, template, type PackagingChannel } from "../release"

const ID = "MendCode.MendCode"
const MANIFESTS = [`${ID}.yaml`, `${ID}.installer.yaml`, `${ID}.locale.en-US.yaml`]

/** The three winget manifests of a version, laid out as in microsoft/winget-pkgs (`manifests/m/MendCode/MendCode/<version>/`). */
const winget: PackagingChannel = {
  name: "winget",
  prereleases: false,
  needsBinaries: false,
  generate: (release) => {
    const values = releaseValues(release)
    const dir = `manifests/m/MendCode/MendCode/${release.version}`
    return Object.fromEntries(MANIFESTS.map((name) => {
      const text = render(template(`winget/${name}.tmpl`), values)
      Bun.YAML.parse(text)
      return [`${dir}/${name}`, { text }]
    }))
  },
}
export default winget
