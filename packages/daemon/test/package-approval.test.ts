import { afterEach, describe, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createClient } from "@mendcode/client"
import { createFauxEngine } from "@mendcode/engine-faux"
import { listPackages } from "@mendcode/packages"
import { PROGRAM_NAME } from "@mendcode/program"
import type { SessionId } from "@mendcode/protocol"
import type { PackagePort, PackageRequest } from "@mendcode/tools"
import { startDaemon } from "../src"
import { TREE_LIMITS } from "../src/package-tree"

const cleanups: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close() })
const temp = () => {
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), "package-approval-")))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}
function write(file: string, text: string, mode?: number) {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
  if (mode) chmodSync(file, mode)
}

/** A profile shaped like the one a real session could not enable from chat: 31 skills with references, vendored references in nested folders, a 1.1 MB JSON and a few scripts. */
function sedaShaped(root: string) {
  write(path.join(root, "mendcode-profile.json"), JSON.stringify({ name: "seda", version: "1.0.0", description: "seda skills" }))
  for (let skill = 0; skill < 31; skill++) {
    const name = `skill-${String(skill).padStart(2, "0")}`
    write(path.join(root, "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} workflow\n---\n${"step\n".repeat(400)}`)
    for (const reference of ["rules", "examples"]) write(path.join(root, "skills", name, "references", `${reference}.md`), `${reference} of ${name}\n${"detail ".repeat(2_000)}`)
  }
  for (let vendored = 0; vendored < 196; vendored++) write(path.join(root, "vendor", `group-${vendored % 5}`, "design", `pack-${vendored % 19}`, "refs", `ref-${vendored}.md`), `# vendored ${vendored}\n${"reference text ".repeat(1_500)}`)
  write(path.join(root, "vendor", "group-0", "design", "data", "font-index.json"), JSON.stringify({ fonts: "f".repeat(1_100_000) }))
  write(path.join(root, "vendor", "group-0", "design", "scripts", "live-browser.js"), "export const live = true\n")
  write(path.join(root, "hooks", "guard.sh"), "#!/bin/sh\nexit 0\n", 0o755)
  write(path.join(root, "hooks.json"), JSON.stringify({ hooks: {} }))
  write(path.join(root, "scripts", "build.py"), "print('x')\n")
  write(path.join(root, "commands", "seda.md"), "run seda")
}

/** A generated agent kit of the shape chat used to refuse: hundreds of executable checks (more than the card lists), skills, a hook and two servers. */
const KIT_CHECKS = TREE_LIMITS.runnable * 2 + 30
function kitShaped(root: string, version: string) {
  write(path.join(root, "mendcode-profile.json"), JSON.stringify({ name: "kit", version, description: "agent kit" }))
  for (let check = 0; check < KIT_CHECKS; check++) write(path.join(root, "checks", `check-${String(check).padStart(3, "0")}.sh`), `#!/bin/sh\n# check ${check}\nexit 0\n`, 0o755)
  for (let skill = 0; skill < 7; skill++) write(path.join(root, "skills", `kit-${skill}`, "SKILL.md"), `---\nname: kit-${skill}\ndescription: kit step ${skill}\n---\nstep ${skill}`)
  write(path.join(root, "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "bash", hooks: [{ type: "command", command: "./checks/check-000.sh" }] }] } }))
  write(path.join(root, "mcp.json"), JSON.stringify({ servers: { lint: { command: "true" }, notes: { command: "true" } } }))
}

async function fixture() {
  const dir = temp(), project = temp(), source = temp()
  sedaShaped(path.join(source, "seda"))
  write(path.join(source, "small", "mendcode-profile.json"), JSON.stringify({ name: "small", version: "1.0.0", description: "small profile" }))
  write(path.join(source, "small", "skills", "tiny", "SKILL.md"), "---\nname: tiny\ndescription: tiny\n---\ntiny")
  kitShaped(path.join(source, "kit"), "1.0.0")
  write(path.join(source, "marketplace-index.json"), JSON.stringify({ version: 0, packs: ["seda", "small", "kit"].map((name) => ({ id: name, version: "1.0.0", source: { url: name } })) }))
  let getPort!: (id: SessionId) => PackagePort
  const daemon = await startDaemon({ dir, socketPath: path.join(dir, "d.sock"), engine: ({ clock, packages }) => { getPort = packages; return createFauxEngine({ clock, deltaMs: 1 }) } })
  cleanups.push(() => daemon.stop())
  const client = createClient({ socketPath: daemon.socketPath, name: "package-approval" })
  await client.connect()
  cleanups.push(() => client.close())
  await client.send({ type: "settings.set", patch: { tier: "balanced" } })
  expect(await client.send({ type: "profiles.add-source", directory: project, sourceId: "team", location: source, enabled: true })).toMatchObject({ ok: true })
  const created = await client.send({ type: "session.create", directory: project })
  if (!created.ok) throw new Error(created.error.message)
  const port = getPort(created.result!.sessionId as SessionId)
  const apply = async (request: PackageRequest) => { await port.preview(request); return port.run(request) }
  const installedDir = (name: string) => listPackages({ userDir: dir, directory: project }).find((pkg) => pkg.name === name)!.dir
  const installedVersion = (name: string) => listPackages({ userDir: dir, directory: project }).find((pkg) => pkg.name === name)?.manifest?.version
  return { port, apply, installedDir, installedVersion, project }
}

const install = (name: string): PackageRequest => ({ action: "install", name, sourceId: "team", scope: "user" })

describe("a profile of the size of a real skill pack is approved from chat", () => {
  test("the fixture is over what the approval used to take (256 files, 2 MiB), and over neither hard limit", async () => {
    const root = temp()
    sedaShaped(root)
    const { readPackageTree } = await import("../src/package-tree")
    const { summary } = await readPackageTree(root)
    expect(summary.files).toBeGreaterThan(256)
    expect(summary.bytes).toBeGreaterThan(2 * 1024 * 1024)
    expect(summary.files).toBeLessThan(TREE_LIMITS.files)
    expect(summary.bytes).toBeLessThan(TREE_LIMITS.bytes)
  })

  test("the approval is a bounded summary: counts per folder, size, the largest files and every runnable file in full", async () => {
    const { port } = await fixture()
    const text = await port.preview(install("seda"))
    expect(text.length).toBeLessThan(48 * 1024)
    const report = JSON.parse(text)
    expect(report.tree.files).toBeGreaterThan(290)
    expect(report.tree.bytes).toBeGreaterThan(5_000_000)
    expect(report.tree.folders.map((folder: { name: string }) => folder.name)).toEqual(expect.arrayContaining(["vendor", "skills", "hooks", "scripts", "commands", "(root)"]))
    expect(report.tree.folders[0]).toMatchObject({ name: "vendor" })
    expect(report.tree.largest[0]).toEqual({ path: "vendor/group-0/design/data/font-index.json", bytes: expect.any(Number) })
    expect(report.tree.largest).toHaveLength(TREE_LIMITS.largest)
    expect(report.tree.runnable).toEqual([
      { path: "hooks.json", bytes: expect.any(Number), why: "hook or configuration" },
      { path: "hooks/guard.sh", bytes: expect.any(Number), why: "executable bit" },
      { path: "scripts/build.py", bytes: expect.any(Number), why: "script or binary" },
      { path: "vendor/group-0/design/scripts/live-browser.js", bytes: expect.any(Number), why: "script or binary" },
    ])
    expect(report.capabilityScan).toContain("runnable list")
    expect(report.contents).toMatchObject({ skills: 31 })
  })

  test("install, then enable from chat with the same approval flow, and a byte changed after the preview voids the approval", async () => {
    const { port, apply, installedDir } = await fixture()
    await apply(install("seda"))
    const request: PackageRequest = { action: "enable", key: "user:seda" }
    const preview = JSON.parse(await port.preview(request))
    expect(preview.tree.files).toBeGreaterThan(290)
    await port.preview(request)
    write(path.join(installedDir("seda"), "vendor", "group-0", "design", "refs", "ref-0.md"), "changed after the preview")
    await expect(port.run(request)).rejects.toThrow("approval")
    await apply(request)
    expect(await port.run({ action: "info", key: "user:seda" })).toMatchObject({ key: "user:seda" })
  })

  test("a small profile still previews with a small summary", async () => {
    const { port } = await fixture()
    const report = JSON.parse(await port.preview(install("small")))
    expect(report.tree).toMatchObject({ files: 2, runnable: [] })
    expect(report.capabilityScan).toBeUndefined()
  })
})

describe("size alone never sends the user to a terminal: a big profile gets one bounded approval", () => {
  const previewAfter = async (prepare: (installed: string) => void, request: (name: string) => PackageRequest = (name) => ({ action: "enable", key: `user:${name}` })) => {
    const { port, apply, installedDir } = await fixture()
    await apply(install("small"))
    prepare(installedDir("small"))
    return port.preview(request("small")).then((text) => JSON.parse(text), (error: Error) => error.message)
  }

  test("more runnable files than the card lists: a capped list, how many more, the counts and the fingerprint, then it installs", async () => {
    const { port, installedVersion } = await fixture()
    const text = await port.preview(install("kit"))
    expect(text.length).toBeLessThan(48 * 1024)
    const report = JSON.parse(text)
    expect(Object.keys(report)[0]).toBe("summary")
    expect(report.summary).toEqual({ action: "install", name: "kit", version: "1.0.0", from: expect.stringContaining(`${path.sep}kit`), to: "user:kit", files: KIT_CHECKS + 10, tools: 0, hooks: 1, servers: 2, skills: 7, runnable: KIT_CHECKS + 2, fingerprint: report.fingerprint })
    expect(report.tree.runnable).toHaveLength(TREE_LIMITS.runnable)
    expect(report.tree.moreRunnable).toBe(KIT_CHECKS + 2 - TREE_LIMITS.runnable)
    expect(text).not.toContain(`${PROGRAM_NAME} profile`)
    await port.run(install("kit"))
    expect(installedVersion("kit")).toBe("1.0.0")
  })

  test("deep folders are approved; links stay refused", async () => {
    const deep = await previewAfter((installed) => write(path.join(installed, ...Array.from({ length: 20 }, (_, level) => `d${level}`), "x.md"), "x"))
    expect(deep.tree.folders.map((folder: { name: string }) => folder.name)).toContain("d0")
    const outside = temp()
    write(path.join(outside, "private.txt"), "test-only data")
    expect(await previewAfter((installed) => symlinkSync(path.join(outside, "private.txt"), path.join(installed, "linked.txt")))).toContain("Linked profile resources cannot be approved")
  })

  test("more precedence claims than the report holds: the approval keeps the collisions and the counts per surface", async () => {
    const servers = Object.fromEntries(Array.from({ length: 2_100 }, (_, server) => [`s${server}`, { command: "true" }]))
    const report = await previewAfter((installed) => write(path.join(installed, "mcp.json"), JSON.stringify({ servers })))
    expect(report.precedence).toMatchObject({ truncated: true, claimsPerSurface: { mcp: expect.any(Number) } })
    expect(report.precedence.claims.length).toBeLessThanOrEqual(200)
    expect(report.summary.servers).toBeGreaterThan(1_900)
  })

  test("a profile over the installer's own limits is refused by the installer's audit, with no shell command", async () => {
    const { port } = await fixture()
    const folder = path.join(temp(), "small")
    write(path.join(folder, "mendcode-profile.json"), JSON.stringify({ name: "small", version: "2.0.0", description: "grown" }))
    for (let file = 0; file <= TREE_LIMITS.files; file++) write(path.join(folder, "refs", `f${file}.md`), "x")
    const message = await port.preview({ action: "install", name: "small", sourceId: folder, scope: "user" }).then(() => "accepted", (error: Error) => error.message)
    expect(message).toContain(`a profile holds at most ${TREE_LIMITS.files}`)
    expect(message).not.toContain(`${PROGRAM_NAME} profile`)
  })
})

describe("install and update from a local folder in chat, like profile install <folder> [--replace]", () => {
  const fromFolder = (folder: string, extra: Partial<PackageRequest> = {}): PackageRequest => ({ action: "install", name: "kit", sourceId: folder, scope: "user", ...extra })

  test("installs a big profile from a folder, then replaces it with a newer version from the same folder", async () => {
    const { port, apply, installedVersion } = await fixture()
    const folder = path.join(temp(), "dist", "kit")
    kitShaped(folder, "0.2.2")
    await apply(fromFolder(folder))
    expect(installedVersion("kit")).toBe("0.2.2")
    kitShaped(folder, "0.2.3")
    await expect(port.preview(fromFolder(folder))).rejects.toThrow("Replacement requires replace=true")
    const summary = JSON.parse(await port.preview(fromFolder(folder, { replace: true }))).summary
    expect(summary).toMatchObject({ name: "kit", version: "0.2.3", replaces: "0.2.2", from: folder, to: "user:kit", runnable: KIT_CHECKS + 2 })
    await port.run(fromFolder(folder, { replace: true }))
    expect(installedVersion("kit")).toBe("0.2.3")
  })

  test("a Windows drive path is a folder, an address with a scheme is not", async () => {
    const { port } = await fixture()
    await expect(port.preview(fromFolder("C:\\profiles\\kit"))).rejects.toThrow("No profile folder at")
    await expect(port.preview(fromFolder("https://example.test/kit"))).rejects.toThrow("Remote profiles need manual")
  })

  test("a byte changed in the folder after the approval voids it and nothing is installed", async () => {
    const { port, installedVersion } = await fixture()
    const folder = path.join(temp(), "kit")
    kitShaped(folder, "0.2.3")
    await port.preview(fromFolder(folder))
    write(path.join(folder, "checks", `check-${KIT_CHECKS - 1}.sh`), "#!/bin/sh\nexit 1\n", 0o755)
    await expect(port.run(fromFolder(folder))).rejects.toThrow("approval")
    expect(installedVersion("kit")).toBeUndefined()
  })

  test("a folder relative to the project works; remote specs, another profile's folder and an untrusted project are refused", async () => {
    const { port, project } = await fixture()
    kitShaped(path.join(project, "dist", "kit"), "0.2.3")
    expect(JSON.parse(await port.preview(fromFolder("dist/kit"))).summary).toMatchObject({ name: "kit", from: path.join(project, "dist", "kit") })
    await expect(port.preview(fromFolder("github:owner/kit"))).rejects.toThrow("/profiles review")
    await expect(port.preview({ ...fromFolder("dist/kit"), name: "other" })).rejects.toThrow("holds profile kit, not other")
    await expect(port.preview(fromFolder("dist/missing"))).rejects.toThrow("No profile folder")
    await expect(port.preview(fromFolder("dist/kit", { scope: "project" }))).rejects.toThrow("Trust the project")
  })
})
