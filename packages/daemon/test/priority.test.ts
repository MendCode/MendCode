import { expect, test } from "bun:test"
import os from "node:os"
import path from "node:path"

/** The tests themselves may run slowed (zsh gives `nice 5` to what it runs with `&`). */
const own = os.getPriority()
const left = own > 0 ? { nice: own } : null

const run = (prefix: string[]) => {
  const code = `const { restorePriority } = await import(${JSON.stringify(path.join(import.meta.dir, "../src/priority.ts"))}); process.stdout.write(JSON.stringify(restorePriority() ?? null))`
  const out = Bun.spawnSync([...prefix, process.execPath, "-e", code])
  expect(out.stderr.toString()).toBe("")
  return JSON.parse(out.stdout.toString())
}

test("a process started normally has nothing to restore", () => {
  expect(run([])).toEqual(left)
})

// A privileged runner may raise its priority back; Linux stops at 19. Windows has no `nice`.
test.skipIf(process.platform === "win32")("a `nice` is left when the system allows it, and told when it does not", () => {
  expect([left, { nice: Math.min(own + 15, process.platform === "linux" ? 19 : 20) }]).toContainEqual(run(["nice", "-n", "15"]))
})

test.if(process.platform === "darwin")("macOS's background mode, which slows every read of the disk, is left at start", () => {
  expect(run(["/usr/sbin/taskpolicy", "-b"])).toEqual(left)
  expect(run(["/usr/sbin/taskpolicy", "-d", "throttle"])).toEqual(left)
})
