"use strict"
// Runs after `npm install`. It downloads nothing: the binary came with the optional package for this machine. Where it can, it puts
// a hard link to that binary in place of bin/mendcode, so running `mendcode` starts the binary directly instead of through node.
// Any failure leaves the JavaScript launcher in place, which works the same, and never fails the install.
const fs = require("node:fs")
const path = require("node:path")
const { binaryPath } = require("./platform.js")

function link() {
  if (process.platform === "win32") return
  const binary = binaryPath()
  if (binary instanceof Error) return
  const launcher = path.join(__dirname, "bin", "mendcode")
  const staged = `${launcher}.native`
  fs.rmSync(staged, { force: true })
  fs.linkSync(binary, staged)
  fs.renameSync(staged, launcher)
}

try {
  link()
} catch {
  // The JavaScript launcher stays: same behaviour, one node process in between.
}
