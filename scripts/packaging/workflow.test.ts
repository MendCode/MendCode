import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { channelNames } from "./generate"

type Step = { name?: string; id?: string; uses?: string; run?: string; if?: string; with?: Record<string, string>; env?: Record<string, string> }
type Job = { needs?: string[]; if?: string; outputs?: Record<string, string>; steps: Step[]; "runs-on": string }
const root = path.join(import.meta.dir, "../..")
const source = readFileSync(path.join(root, ".github/workflows/release.yml"), "utf8")
const workflow = Bun.YAML.parse(source) as { jobs: Record<string, Job> }
const assetsSource = readFileSync(path.join(root, ".github/actions/release-assets/action.yml"), "utf8")
const assetsAction = Bun.YAML.parse(assetsSource) as { runs: { steps: Step[] } }
const ASSETS = "./.github/actions/release-assets"

/** Each publishing job and the secret that turns it on; nfpm has no job of its own (the release job builds the .deb and .rpm). */
const PUBLISHERS = { npm: "NPM_TOKEN", homebrew: "HOMEBREW_TAP_TOKEN", scoop: "SCOOP_BUCKET_TOKEN", winget: "WINGET_TOKEN", aur: "AUR_SSH_PRIVATE_KEY", nix: "NIX_FLAKE_TOKEN", cloudsmith: "CLOUDSMITH_API_KEY" } as const
const STABLE_ONLY = ["homebrew", "scoop", "winget", "aur", "nix", "cloudsmith"]

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mendcode-packaging-wf-"))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe("the package-manager jobs of the release workflow", () => {
  test("every channel in scripts/packaging/channels has its job, or is the .deb/.rpm step of the release job", () => {
    for (const channel of channelNames()) {
      if (channel === "nfpm") continue
      expect({ channel, job: channel in workflow.jobs }).toEqual({ channel, job: true })
    }
    const build = workflow.jobs.release!.steps.find((step) => step.run?.includes("generate.ts nfpm"))!
    expect(build.if).toBe("${{ !contains(env.TAG, '-nightly.') && !startsWith(env.TAG, 'dev-') }}")
    expect(build.env).toMatchObject({ NFPM_VERSION: expect.stringMatching(/^\d+\.\d+\.\d+$/), NFPM_SHA256: expect.stringMatching(/^[a-f0-9]{64}$/) })
    expect(build.run).toContain('sha256sum --check --strict')
    // The packages are made before the signing step, so they are signed and in SHA256SUMS like every other file.
    const steps = workflow.jobs.release!.steps
    expect(steps.indexOf(build)).toBeLessThan(steps.findIndex((step) => step.name === "Sign release payloads with keyless OIDC"))
    expect(steps.find((step) => step.name === "Sign release payloads with keyless OIDC")!.run).toContain("dist/mendcode_*.deb")
  })

  test("each publishes only when the gate says so, after the release, from files it verified first", () => {
    const gate = workflow.jobs.packages!
    expect(gate.needs).toEqual(["checks", "release"])
    expect(gate.if).toContain("-nightly.")
    expect(gate.if).toContain("dev-")
    for (const [channel, secret] of Object.entries(PUBLISHERS)) {
      const job = workflow.jobs[channel]!
      expect({ channel, needs: job.needs, if: job.if }).toEqual({ channel, needs: ["checks", "packages"], if: `needs.packages.outputs.${channel} == 'true'` })
      expect(gate.outputs![channel]).toBe(`\${{ steps.gate.outputs.${channel} }}`)
      const verify = job.steps.findIndex((step) => step.uses === ASSETS)
      const generate = job.steps.findIndex((step) => step.run?.includes("scripts/packaging/generate.ts") || step.run?.includes("cloudsmith push"))
      expect({ channel, verify: verify >= 0, before: verify < generate }).toEqual({ channel, verify: true, before: true })
      expect(job.steps.find((step) => step.uses === ASSETS)!.with).toMatchObject({ tag: "${{ env.TAG }}", token: "${{ github.token }}" })
      // The secret is read by the gate and by its own job, nowhere else.
      const readers = Object.entries(workflow.jobs).filter(([, other]) => JSON.stringify(other).includes(`secrets.${secret}`)).map(([name]) => name)
      expect({ secret, readers }).toEqual({ secret, readers: ["packages", channel] })
    }
  })

  function runGate({ prerelease, secrets }: { prerelease: boolean; secrets: string[] }) {
    const dir = temp()
    const output = path.join(dir, "output")
    const summary = path.join(dir, "summary")
    const step = workflow.jobs.packages!.steps.find((each) => each.id === "gate")!
    const env: Record<string, string> = { PATH: process.env.PATH!, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, PRERELEASE: String(prerelease) }
    for (const [name, value] of Object.entries(step.env!)) {
      const secret = /secrets\.(\w+)/.exec(value)?.[1]
      if (secret) env[name] = String(secrets.includes(secret))
    }
    const run = Bun.spawnSync(["bash", "-euo", "pipefail", "-c", step.run!], { env, stderr: "pipe" })
    expect(run.stderr.toString()).toBe("")
    expect(run.exitCode).toBe(0)
    const decided = Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").map((line) => line.split("=")))
    return { decided, summary: readFileSync(summary, "utf8") }
  }

  test("the gate skips every channel whose secret is missing and says why, instead of failing", () => {
    const { decided, summary } = runGate({ prerelease: false, secrets: [] })
    expect(decided).toEqual(Object.fromEntries(Object.keys(PUBLISHERS).map((channel) => [channel, "false"])))
    for (const [channel, secret] of Object.entries(PUBLISHERS)) expect(summary).toContain(`- ${channel}: skipped, the secret ${secret} is not set`)
  })

  test("a stable release goes to every channel that is set up; a beta only to npm", () => {
    const all = Object.values(PUBLISHERS)
    expect(runGate({ prerelease: false, secrets: all }).decided).toEqual(Object.fromEntries(Object.keys(PUBLISHERS).map((channel) => [channel, "true"])))
    const beta = runGate({ prerelease: true, secrets: all })
    expect(beta.decided).toEqual(Object.fromEntries(Object.keys(PUBLISHERS).map((channel) => [channel, String(!STABLE_ONLY.includes(channel))])))
    expect(beta.summary).toContain("- homebrew: skipped, it follows stable releases only")
    expect(runGate({ prerelease: false, secrets: ["HOMEBREW_TAP_TOKEN"] }).decided).toMatchObject({ homebrew: "true", npm: "false", aur: "false" })
  })

  test("npm publishes the platform packages before the launcher, skips versions already there, and a beta under its beta tag", () => {
    const publish = workflow.jobs.npm!.steps.find((step) => step.run?.includes("npm publish"))!
    expect(publish.run).toContain('for dir in "$RUNNER_TEMP"/npm/cli-* "$RUNNER_TEMP/npm/mendcode"; do')
    expect(publish.run).toContain('npm view "$name@$VERSION" version')
    expect(publish.run).toContain("dist_tag=beta")
    expect(publish.env).toMatchObject({ NODE_AUTH_TOKEN: "${{ secrets.NPM_TOKEN }}" })
  })

  test("the AUR push trusts only the AUR's published host key", () => {
    const push = workflow.jobs.aur!.steps.find((step) => step.name === "Push to the AUR")!
    expect(push.env!.AUR_HOST_KEY).toBe("aur.archlinux.org ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEuBKrPzbawxA/k2g6NcyV5jmqwJ2s+zpgZGZ7tpLIcN")
    expect(push.run).toContain("StrictHostKeyChecking=yes")
  })

  test("release-assets checks the signature of SHA256SUMS against this workflow at the tag, then every file, and its shell parses", () => {
    for (const step of assetsAction.runs.steps) {
      if (step.uses) expect(step.uses).toMatch(/^[\w/-]+@[0-9a-f]{40}$/)
      if (!step.run) continue
      expect(step.run.indexOf("cosign verify-blob")).toBeLessThan(step.run.indexOf("sha256sum --check"))
      expect(step.run).toContain('--certificate-identity "https://github.com/$GITHUB_REPOSITORY/.github/workflows/release.yml@refs/tags/$TAG"')
      expect(step.run).toContain("--certificate-oidc-issuer https://token.actions.githubusercontent.com")
      const parsed = Bun.spawnSync(["bash", "-n"], { stdin: new TextEncoder().encode(step.run), stderr: "pipe" })
      expect(parsed.exitCode).toBe(0)
    }
  })
})

describe("push-repo.sh", () => {
  const script = path.join(import.meta.dir, "push-repo.sh")
  const git = (cwd: string, ...args: string[]) => {
    const run = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: cwd } })
    if (run.exitCode !== 0) throw new Error(run.stderr.toString())
    return run.stdout.toString().trim()
  }

  test("commits the generated files to an empty repository's main, then commits nothing when they did not change", () => {
    const dir = temp()
    const remote = path.join(dir, "acme", "tap.git")
    mkdirSync(remote, { recursive: true })
    git(remote, "init", "--quiet", "--bare", "--initial-branch=main")
    const generated = path.join(dir, "generated")
    mkdirSync(path.join(generated, "Formula"), { recursive: true })
    writeFileSync(path.join(generated, "Formula", "mendcode.rb"), "version 1\n")
    const push = (message: string) => Bun.spawnSync(["bash", script, "acme/tap", generated, message], { env: { PATH: process.env.PATH!, HOME: dir, GIT_CONFIG_NOSYSTEM: "1", PUSH_TOKEN: "test", PUSH_BASE_URL: `file://${dir}` }, stdout: "pipe", stderr: "pipe" })
    const first = push("mendcode 1.0.0")
    expect({ code: first.exitCode, stderr: first.stderr.toString() }).toEqual({ code: 0, stderr: "" })
    expect(git(remote, "log", "--format=%s", "main")).toBe("mendcode 1.0.0")
    expect(git(remote, "show", "main:Formula/mendcode.rb")).toBe("version 1")
    const again = push("mendcode 1.0.0")
    expect(again.stdout.toString()).toContain("nothing to commit")
    writeFileSync(path.join(generated, "Formula", "mendcode.rb"), "version 2\n")
    expect(push("mendcode 1.0.1").exitCode).toBe(0)
    expect(git(remote, "log", "--format=%s", "main").split("\n")).toEqual(["mendcode 1.0.1", "mendcode 1.0.0"])
  })

  test("refuses to run without a token", () => {
    const run = Bun.spawnSync(["bash", script, "acme/tap", temp(), "message"], { env: { PATH: process.env.PATH! }, stderr: "pipe" })
    expect(run.exitCode).not.toBe(0)
    expect(run.stderr.toString()).toContain("PUSH_TOKEN must hold a token")
  })
})
