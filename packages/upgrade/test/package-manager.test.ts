import { afterEach, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import path from "node:path"
import { upgradeText } from "../src/command"
import { packageManagerOf, type PackageManager } from "../src/package-manager"
import { runUpgrade, type UpgradeRequest } from "../src/upgrade"
import { fakePorts, LINUX_X64, release, REPO, tempDir } from "./helpers"

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

describe("packageManagerOf", () => {
  test("names the manager for each place a package puts the program", () => {
    const cases: Array<[string, PackageManager["id"]]> = [
      ["/usr/local/lib/node_modules/mendcode/bin/mendcode", "npm"],
      ["/home/u/.local/share/pnpm/global/5/node_modules/@mendcode/cli-linux-x64/bin/mendcode", "npm"],
      ["/opt/homebrew/Cellar/mendcode/0.1.0/bin/mendcode", "homebrew"],
      ["/home/linuxbrew/.linuxbrew/Cellar/mendcode/0.1.0/bin/mendcode", "homebrew"],
      ["C:\\Users\\u\\scoop\\apps\\mendcode\\current\\mendcode.exe", "scoop"],
      ["C:\\Users\\u\\AppData\\Local\\Microsoft\\WinGet\\Packages\\MendCode.MendCode_Microsoft.Winget.Source_8wekyb3d8bbwe\\mendcode.exe", "winget"],
      ["C:\\Users\\u\\AppData\\Local\\Microsoft\\WinGet\\Links\\mendcode.exe", "winget"],
      ["/nix/store/abc-mendcode-0.1.0/bin/mendcode", "nix"],
      ["/usr/bin/mendcode", "system"],
    ]
    for (const [file, id] of cases) expect({ file, id: packageManagerOf(file)?.id }).toEqual({ file, id })
  })

  test("npm's command follows the channel, so a beta is not replaced by the stable build", () => {
    const file = "/usr/local/lib/node_modules/mendcode/bin/mendcode"
    expect(packageManagerOf(file)?.update).toContain("mendcode@latest")
    expect(packageManagerOf(file, "stable")?.update).toContain("mendcode@latest")
    expect(packageManagerOf(file, "beta")?.update).toContain("mendcode@beta")
    expect(packageManagerOf(file, "nightly")?.update).toContain("npm has no nightly builds")
  })

  test("the installer's places and a run from source belong to no package manager", () => {
    for (const file of ["/home/u/.local/bin/mendcode", "/usr/local/bin/mendcode", "/Users/u/.mendcode/bin/mendcode", "C:\\Users\\u\\AppData\\Local\\Programs\\mendcode\\mendcode.exe"]) expect(packageManagerOf(file)).toBeUndefined()
    expect(packageManagerOf(undefined)).toBeUndefined()
  })
})

describe("upgrade of a program a package manager installed", () => {
  function sandbox(installPath: string) {
    const temp = tempDir()
    cleanups.push(temp.cleanup)
    const dataDir = path.join(temp.dir, "data")
    const request = (overrides: Partial<UpgradeRequest> = {}): UpgradeRequest => ({ dataDir, home: path.join(temp.dir, "home"), repo: REPO, check: false, force: false, rollback: false, currentVersion: "1.0.0", platform: LINUX_X64, installPath, ...overrides })
    return { dataDir, request }
  }
  const newer = () => fakePorts([release({ tag: "v1.1.0", binaries: { "mendcode-1.1.0-linux-x64": "v1.1.0" } })])

  test("an install names the manager's own update command and touches nothing, network included", async () => {
    const box = sandbox("/opt/homebrew/Cellar/mendcode/1.0.0/bin/mendcode")
    const fake = newer()
    await expect(runUpgrade(box.request(), fake.ports)).rejects.toThrow("installed by Homebrew; update it with brew upgrade mendcode")
    await expect(runUpgrade(box.request({ rollback: true }), fake.ports)).rejects.toMatchObject({ code: "package-managed" })
    expect(fake.requested).toEqual([])
    expect(existsSync(box.dataDir)).toBe(false)
  })

  test("--check still reports and says which command updates it", async () => {
    const box = sandbox("/usr/local/lib/node_modules/mendcode/bin/mendcode")
    const result = await runUpgrade(box.request({ check: true }), newer().ports)
    expect(result).toMatchObject({ status: "update-available", latest: "v1.1.0", packageManager: { id: "npm" } })
    expect(upgradeText(result, { check: true })).toContain("update it with npm install -g mendcode@latest")
  })
})
