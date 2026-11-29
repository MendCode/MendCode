import { spawn, spawnSync } from "node:child_process"
import { constants, closeSync, openSync } from "node:fs"
import { chmod, lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"
import { sameDir } from "@mendcode/program/data-dir"
import { daemonLogPaths, daemonLogs } from "./daemon-logs"
import { droppedEnvArgs, hostSessionEnvNames, withoutHostSessionEnv } from "@mendcode/client/inherited-env"
import { writerLockOwner } from "@mendcode/store"

export type ServiceAction = "plan" | "install" | "start" | "stop" | "restart" | "uninstall" | "status" | "logs"
export type ServiceOptions = { dir: string; cwd: string; command: string[]; engine?: string; /** Present: the service daemon may listen for remote clients. Its entries are `--listen`, `--tls-cert` and `--tls-key` with their values; none reads `<dir>/remote.json`. Absent: local only. */ remote?: string[]; serviceDir?: string; platform?: string; home?: string; uid?: number }

const REMOTE_FLAGS = new Set(["--listen", "--tls-cert", "--tls-key"])
/** The remote entries of a service: flag/value pairs of the three listener flags, each once. */
export function validRemoteArgs(value: unknown): value is string[] {
  if (!Array.isArray(value) || value.length % 2 || value.length > 6) return false
  const seen = new Set<string>()
  for (let i = 0; i < value.length; i += 2) {
    const [flag, text] = [value[i], value[i + 1]]
    if (typeof flag !== "string" || !REMOTE_FLAGS.has(flag) || seen.has(flag) || typeof text !== "string" || !text || text.startsWith("--")) return false
    seen.add(flag)
  }
  return true
}
/** The listener flags an installed definition passes (systemd `ExecStart=` or a launchd plist), for a binding that does not record them. */
export function remoteArgsFromDefinition(text: string): string[] | undefined {
  const unescape = (value: string) => value.replace(/\\(.)/g, "$1").replaceAll("%%", "%").replaceAll("$$", "$")
  const tokens = text.includes("<key>ProgramArguments</key>")
    ? [...text.matchAll(/<string>([^<]*)<\/string>/g)].map((match) => match[1]!.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&amp;", "&"))
    // systemd splits an `ExecStart=` line on blanks and lets a word be quoted: the definition this daemon writes quotes every word, a hand-edited one may not.
    : [...(text.split("\n").find((line) => line.startsWith("ExecStart="))?.slice(10) ?? "").matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g)].map((match) => match[1] !== undefined ? unescape(match[1]) : match[2] ?? match[3]!)
  const found: string[] = []
  for (const flag of ["--listen", "--tls-cert", "--tls-key"]) {
    const at = tokens.indexOf(flag)
    if (at >= 0 && tokens[at + 1]) found.push(flag, tokens[at + 1]!)
  }
  return found.length && validRemoteArgs(found) ? found : undefined
}
export type ServicePlan = {
  label: string
  backend: "launchd" | "systemd-user" | "unsupported"
  supported: boolean
  dataDir: string
  cwd: string
  definitionPath: string
  bindingPath: string
  stdoutPath: string
  stderrPath: string
  programArguments: string[]
  installCommand: string[]
  startCommand: string[]
  stopCommand: string[]
  statusCommand: string[]
  uninstallCommand: string[]
}
export type ServiceResult = ServicePlan & { installed?: boolean; loaded?: boolean; drift?: string[]; detail?: string }
export type ServiceExecutor = (command: string[]) => { code: number; stdout: string; stderr: string }

const LABEL = "com.mendcode.v2.daemon"

/** How long a detached daemon waits with no client, work or standing feature before it stops itself. */
export const DETACHED_IDLE_EXIT_MS = 10 * 60_000

/** The user service keeps its daemon on purpose (launchd and systemd would restart one that left): it never stops for being idle. */
export function runsAsUserService(env: NodeJS.ProcessEnv) {
  return env.MENDCODE_SERVICE === "1" || env.MENDCODE_V2_SERVICE === "1" || env.XPC_SERVICE_NAME === LABEL || Boolean(env.INVOCATION_ID)
}
const xml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;")
const unitQuote = (text: string) => '"' + text.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%").replaceAll("$", () => "$$") + '"'

/** Path-valued directives (WorkingDirectory=, StandardOutput=append:) take the rest of the line literally: quotes are not parsed there, spaces need no escape, only `%` is a specifier. A line break would start another directive, so it is refused. */
function unitPath(text: string) {
  if (!text.startsWith("/") || /[\u0000-\u001f\u007f]/.test(text)) throw new Error("[SERVICE]: systemd needs an absolute path without control characters")
  return text.replaceAll("%", "%%")
}

export function daemonServicePlan(options: ServiceOptions): ServicePlan {
  const platform = options.platform ?? process.platform
  const home = options.home ?? homedir()
  const backend = platform === "darwin" ? "launchd" : platform === "linux" ? "systemd-user" : "unsupported"
  const serviceDir = options.serviceDir ?? (platform === "darwin" ? path.join(home, "Library", "LaunchAgents") : path.join(home, ".config", "systemd", "user"))
  const dir = path.resolve(options.dir)
  const cwd = path.resolve(options.cwd)
  const programArguments = [...options.command, "--dir", dir, "--cwd", cwd, ...(options.remote ? options.remote : ["--local-only"]), ...(options.engine ? ["--engine", options.engine] : [])]
  if (options.remote && !validRemoteArgs(options.remote)) throw new Error("Invalid daemon service listener arguments")
  if (!options.command.length || programArguments.some((arg) => /[\x00-\x1f\x7f]/.test(arg))) throw new Error("Invalid daemon service arguments")
  if (!path.isAbsolute(options.command[0]!)) throw new Error("Daemon service executable must be absolute")
  const definitionPath = path.join(path.resolve(serviceDir), `${LABEL}.${backend === "launchd" ? "plist" : "service"}`)
  const domain = `gui/${options.uid ?? process.getuid?.() ?? 0}`
  const unit = `${LABEL}.service`
  const logs = daemonLogPaths(dir)
  return {
    label: LABEL, backend, supported: backend !== "unsupported", dataDir: dir, cwd, definitionPath,
    bindingPath: path.join(path.resolve(serviceDir), `${LABEL}.json`), stdoutPath: logs.stdout, stderrPath: logs.stderr, programArguments,
    installCommand: backend === "systemd-user" ? ["systemctl", "--user", "enable", unit] : [],
    startCommand: backend === "launchd" ? ["launchctl", "bootstrap", domain, definitionPath] : ["systemctl", "--user", "start", unit],
    stopCommand: backend === "launchd" ? ["launchctl", "bootout", `${domain}/${LABEL}`] : ["systemctl", "--user", "stop", unit],
    statusCommand: backend === "launchd" ? ["launchctl", "print", `${domain}/${LABEL}`] : ["systemctl", "--user", "is-active", unit],
    uninstallCommand: backend === "systemd-user" ? ["systemctl", "--user", "disable", unit] : [],
  }
}

export function daemonServiceDefinition(plan: ServicePlan) {
  if (plan.backend === "launchd") return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${plan.label}</string>
<key>ProgramArguments</key><array>${plan.programArguments.map((arg) => `<string>${xml(arg)}</string>`).join("")}</array>
<key>WorkingDirectory</key><string>${xml(plan.cwd)}</string>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>EnvironmentVariables</key><dict><key>MENDCODE_V2_SERVICE</key><string>1</string></dict>
<key>ThrottleInterval</key><integer>5</integer>
<key>Umask</key><integer>63</integer>
<key>StandardOutPath</key><string>${xml(plan.stdoutPath)}</string>
<key>StandardErrorPath</key><string>${xml(plan.stderrPath)}</string>
</dict></plist>
`
  if (plan.backend !== "systemd-user") throw new Error("User service activation supports macOS/Linux only; use daemon start or daemon run")
  return `[Unit]
Description=MendCode user daemon (loops and Dream)

[Service]
Type=simple
WorkingDirectory=${unitPath(plan.cwd)}
ExecStart=${plan.programArguments.map(unitQuote).join(" ")}
Environment=MENDCODE_V2_SERVICE=1
Restart=always
RestartSec=5
UMask=0077
StandardOutput=append:${unitPath(plan.stdoutPath)}
StandardError=append:${unitPath(plan.stderrPath)}

[Install]
WantedBy=default.target
`
}

const readOptional = async (file: string) => {
  try {
    if ((await lstat(file)).isSymbolicLink()) throw new Error("Service files must not be symlinks")
    return await readFile(file, "utf8")
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error }
}

/** One fixed user label: different projects cannot install competing loop/Dream daemons. */
export function createUserService(options: ServiceOptions, execute: ServiceExecutor = (command) => {
  const result = spawnSync(command[0]!, command.slice(1), { encoding: "utf8", timeout: 5000, maxBuffer: 64 * 1024 })
  return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.error?.message ?? result.stderr ?? "" }
}) {
  const requested = daemonServicePlan(options)
  const run = (command: string[]) => {
    if (!command.length) return
    const result = execute(command)
    if (result.code !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || `${command[0]} failed`)
  }
  async function binding(requireMatch = true) {
    const text = await readOptional(requested.bindingPath)
    if (!text) return undefined
    const value = JSON.parse(text) as ServiceOptions
    if (typeof value.dir !== "string" || typeof value.cwd !== "string" || !Array.isArray(value.command) || !value.command.every((item) => typeof item === "string") || (value.engine !== undefined && typeof value.engine !== "string") || (value.remote !== undefined && !validRemoteArgs(value.remote))) throw new Error("Invalid daemon service binding")
    if (requireMatch && !sameDir(value.dir, requested.dataDir)) throw new Error(`User service belongs to ${value.dir}; use that --dir`)
    const { remote: _requested, ...base } = options
    return daemonServicePlan({ ...base, dir: value.dir, cwd: value.cwd, command: value.command, ...(value.engine ? { engine: value.engine } : {}), ...(value.remote ? { remote: value.remote } : {}) })
  }
  async function status(): Promise<ServiceResult> {
    const plan = await binding(false) ?? requested
    const definition = await readOptional(plan.definitionPath)
    const loaded = plan.supported ? execute(plan.statusCommand) : { code: 1, stdout: "", stderr: "No user service manager on this platform; use daemon start or daemon run" }
    const drift = [...(definition === undefined ? ["definition-missing"] : definition !== daemonServiceDefinition(plan) ? ["definition-drift"] : []), ...(!sameDir(plan.dataDir, requested.dataDir) ? ["data-dir-mismatch"] : [])]
    return { ...plan, installed: definition !== undefined, loaded: loaded.code === 0, drift, detail: (loaded.stdout || loaded.stderr).trim().slice(0, 2000) }
  }
  async function control(action: ServiceAction): Promise<ServiceResult> {
    if (action === "plan") return requested
    if (!requested.supported) throw new Error("User service activation supports macOS/Linux only; use daemon start or daemon run")
    const plan = await binding() ?? requested
    if (action === "status") return status()
    const existing = await status()
    if (action === "install") {
      if (existing.loaded) throw new Error("Stop the user service before reinstalling")
      if (existing.installed && !await readOptional(plan.bindingPath)) throw new Error("Service definition has no MendCode binding; refusing to overwrite")
      await mkdir(path.dirname(plan.definitionPath), { recursive: true })
      await mkdir(path.dirname(plan.stdoutPath), { recursive: true, mode: 0o700 })
      for (const file of [plan.stdoutPath, plan.stderrPath]) {
        const fd = openSync(file, constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
        closeSync(fd)
        await chmod(file, 0o600)
      }
      await writeFile(plan.definitionPath, daemonServiceDefinition(requested), { mode: 0o600 })
      await writeFile(plan.bindingPath, JSON.stringify({ dir: requested.dataDir, cwd: requested.cwd, command: options.command, ...(options.engine ? { engine: options.engine } : {}), ...(options.remote ? { remote: options.remote } : {}) }) + "\n", { mode: 0o600 })
      if (plan.backend === "systemd-user") run(["systemctl", "--user", "daemon-reload"])
      run(plan.installCommand)
      return status()
    }
    if (!existing.installed || existing.drift?.length) throw new Error("Install a matching user service definition first")
    if (action === "start") { if (!existing.loaded) run(plan.startCommand) }
    else if (action === "stop") { if (existing.loaded) run(plan.stopCommand) }
    else if (action === "restart") { if (existing.loaded) run(plan.stopCommand); run(plan.startCommand) }
    else if (action === "uninstall") {
      if (existing.loaded) run(plan.stopCommand)
      run(plan.uninstallCommand)
      const trash = path.join(plan.dataDir, "service", "trash", String(Date.now()))
      await mkdir(trash, { recursive: true, mode: 0o700 })
      await rename(plan.definitionPath, path.join(trash, path.basename(plan.definitionPath)))
      if (await readOptional(plan.bindingPath)) await rename(plan.bindingPath, path.join(trash, path.basename(plan.bindingPath)))
      if (plan.backend === "systemd-user") run(["systemctl", "--user", "daemon-reload"])
    }
    return status()
  }
  /** Stops a loaded service whatever its definition says: a definition that differs from today's template is stopped by the same command. */
  async function stopLoaded() {
    const existing = await status()
    if (existing.loaded) run(existing.stopCommand)
    return existing
  }
  return { plan: requested, control, status, stopLoaded, logs: (lines = 100) => daemonLogs(requested.dataDir, lines) }
}

/** Detached startup owns file descriptors only until spawn; the daemon owns its existing writer lock. */
/** The live daemon process holding `dir`'s writer lock, answering or not. */
export const daemonLockOwner = (dir: string) => writerLockOwner(path.join(dir, "mendd.lock"))

export async function launchUserDaemon(options: ServiceOptions) {
  const plan = daemonServicePlan(options)
  await mkdir(path.dirname(plan.stdoutPath), { recursive: true, mode: 0o700 })
  const descriptors: number[] = []
  try {
    for (const file of [plan.stdoutPath, plan.stderrPath]) descriptors.push(openSync(file, constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600))
    // A Claude Code shell's session variables stay with the command that asked; launchd and systemd start theirs without them.
    const dropped = droppedEnvArgs(hostSessionEnvNames(process.env))
    const child = spawn(plan.programArguments[0]!, [...plan.programArguments.slice(1), ...dropped], { cwd: plan.cwd, detached: true, stdio: ["ignore", descriptors[0]!, descriptors[1]!], env: withoutHostSessionEnv(process.env) })
    await new Promise<void>((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject) })
    child.unref()
    return child.pid!
  } finally { for (const fd of descriptors) closeSync(fd) }
}
