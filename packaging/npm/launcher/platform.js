"use strict"
// Which optional package carries this machine's binary, and where that binary is. Shared by bin/mendcode and install.js.
const path = require("node:path")

const TARGETS = {
  "darwin-arm64": "darwin-arm64",
  "darwin-x64": "darwin-x64",
  "linux-arm64": "linux-arm64",
  "linux-x64": "linux-x64",
  "win32-x64": "windows-x64",
}

function target() {
  return TARGETS[`${process.platform}-${process.arch}`]
}

/** The binary's absolute path, or an Error that says what to do instead. */
function binaryPath() {
  const name = target()
  if (!name) return new Error(`mendcode has no binary for ${process.platform}-${process.arch}; the release page lists the platforms it is built for: https://github.com/MendCode/MendCode/releases`)
  const pkg = `@mendcode/cli-${name}`
  const file = `bin/mendcode${process.platform === "win32" ? ".exe" : ""}`
  try {
    return path.join(path.dirname(require.resolve(`${pkg}/package.json`)), file)
  } catch {
    return new Error(`mendcode could not find ${pkg}, the package that carries the binary for this machine. It is an optional dependency: reinstall without --no-optional or --omit=optional (npm install -g mendcode)`)
  }
}

module.exports = { binaryPath, target }
