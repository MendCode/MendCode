import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createEnvironmentRefresh } from "../src/environment-refresh"

const folders: string[] = []
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }) })
const temp = () => {
  const folder = mkdtempSync(path.join(tmpdir(), "mend-env-refresh-test-"))
  folders.push(folder)
  return folder
}

describe("the script Claude Code sources before each command", () => {
  test("a daemon that inherited its own script does not make it source itself", () => {
    const dir = path.join(temp(), "mendcode-claude-env-1abc")
    const script = path.join(dir, "env.sh")
    const started = createEnvironmentRefresh({ dir, inherited: script }).start()
    expect(started?.env.CLAUDE_ENV_FILE).toBe(script)
    expect(readFileSync(script, "utf8")).not.toContain(script)
  })

  test("another MendCode daemon's script is not sourced either", () => {
    const folder = temp()
    const other = path.join(folder, "mendcode-claude-env-other", "env.sh")
    mkdirSync(path.dirname(other))
    writeFileSync(other, "export FROM_OTHER=1\n")
    const started = createEnvironmentRefresh({ dir: path.join(folder, "mendcode-claude-env-1abc"), inherited: other }).start()
    expect(readFileSync(started!.env.CLAUDE_ENV_FILE!, "utf8")).not.toContain(other)
  })

  test("a user's script is kept whatever its folder is called", () => {
    const folder = temp()
    const own = path.join(folder, "mendcode-claude-env-custom", "setup.sh")
    mkdirSync(path.dirname(own))
    writeFileSync(own, "export FROM_USER=kept\n")
    const started = createEnvironmentRefresh({ dir: path.join(folder, "mendcode-claude-env-1abc"), inherited: own }).start()!
    expect(readFileSync(started.env.CLAUDE_ENV_FILE!, "utf8")).toContain(own)
  })

  test.skipIf(process.platform === "win32")("the user's own file is still sourced first", () => {
    const folder = temp()
    const own = path.join(folder, "my-env.sh")
    writeFileSync(own, "export FROM_USER=kept\n")
    const started = createEnvironmentRefresh({ dir: path.join(folder, "mendcode-claude-env-1abc"), inherited: own }).start()!
    const run = Bun.spawnSync(["/bin/sh", "-c", `. "$CLAUDE_ENV_FILE"; printf '%s' "$FROM_USER"`], { env: { PATH: "/usr/bin:/bin", ...started.env } })
    expect(run.stdout.toString()).toBe("kept")
  })
})
