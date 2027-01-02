import { expect, test } from "bun:test"
import path from "node:path"

test("a daemon with no log of its own dates every line it writes", () => {
  const out = Bun.spawnSync([process.execPath, "-e", `const { stderrLog } = await import(${JSON.stringify(path.join(import.meta.dir, "../src/logging.ts"))}); stderrLog("warn", "[DAEMON]: slow")`])
  expect(out.stderr.toString()).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z WARN \[DAEMON\]: slow\n$/)
})

test("every line of a message of several lines is dated", () => {
  const out = Bun.spawnSync([process.execPath, "-e", `const { stderrLog } = await import(${JSON.stringify(path.join(import.meta.dir, "../src/logging.ts"))}); stderrLog("error", "first\\nsecond")`])
  expect(out.stderr.toString()).toMatch(/^\d{4}\S+Z ERROR first\n\d{4}\S+Z ERROR second\n$/)
})
