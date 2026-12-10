import { releaseValues, render, template, type PackagingChannel } from "../release"

/** `bucket/mendcode.json` for the bucket MendCode/scoop-bucket: the Windows binary by URL and SHA256, with Scoop's own autoupdate. */
const scoop: PackagingChannel = {
  name: "scoop",
  prereleases: false,
  needsBinaries: false,
  generate: (release) => {
    const text = render(template("scoop/mendcode.json.tmpl"), releaseValues(release))
    JSON.parse(text)
    return { "bucket/mendcode.json": { text } }
  },
}
export default scoop
