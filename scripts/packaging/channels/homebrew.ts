import { releaseValues, render, template, type PackagingChannel } from "../release"

/** `Formula/mendcode.rb` for the tap MendCode/homebrew-tap: macOS and Linux, Intel and ARM, by URL and SHA256. */
const homebrew: PackagingChannel = {
  name: "homebrew",
  prereleases: false,
  needsBinaries: false,
  generate: (release) => ({ "Formula/mendcode.rb": { text: render(template("homebrew/mendcode.rb.tmpl"), releaseValues(release)) } }),
}
export default homebrew
