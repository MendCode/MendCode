#!/usr/bin/env bun
import { parseRemoteFlags, parseTokenCommand, remoteTransport, REMOTE_DISABLED_NOTE, runTokenCommand } from "./remote"
import { createClient, type CommandInput } from "@mendcode/client"
import { defaultLocalTransport, localEndpointPath, readLocalEndpoint } from "@mendcode/client/local-endpoint"
import type { GlobalEvent, SessionEvent, SessionId, SessionSummary, Settings, ThemesReport } from "@mendcode/protocol"
import type { ParseResult } from "./automation"
import { COMPAT, compatEnvelope } from "./compat"
import { computeBuildId } from "@mendcode/build-id"
import { homedir, tmpdir } from "node:os"
import { existsSync } from "node:fs"
import { mkdtemp, realpath, stat } from "node:fs/promises"
import path from "node:path"
import { inspectLockOwner } from "@mendcode/program/daemon-identity"
import { DEFAULT_DIR, runInherited, ensureDaemon, envDataDir, niceOf, slowedDaemon, stopIfStale, terminateDaemon, waitForSocketGone, warmBinary } from "./launcher"
import { resolveProcessMode, startsSolo } from "./process-modes"
import { loadRunOutput, type RunOutput } from "./run-output"
import { readPipedStdin, STDIN_FIRST_BYTE_MS } from "./run-stdin"
import { launchesWithoutCommand, parseStartup, prepareStartup, prepareRunSubmission, STARTUP_USAGE, type Startup } from "./startup"
import type { createApp as CreateApp } from "./ui/app"
import type { PresentationMode } from "./view/transcript"
import { readTuiProfile } from "./view/tui-profile"
import { createEscapeHold } from "./ui/escape-hold"
import packageJson from "../package.json"
import { parseGlobalOptions, cliLogger } from "./global-options"
import { commandIndex, dataDirFlag, HTTP_USAGE, parseServerCommand } from "./http-cli"
import type { DaemonServiceCommand } from "./daemon-service"
import { daemonCommand } from "./launcher"
import { clearRestart, markRestart } from "./restart-mark"
import { droppedEnvLog, hostSessionEnvNames, restartWithoutHostSessionEnv, withoutHostSessionEnv } from "@mendcode/client/inherited-env"
import { parseToolDesignCommand, parseViewCommand, runToolDesignCommand, runViewCommand } from "./view-args"
import { parsePackageFileCommand, runPackageFileCommand } from "./package-file-command"
import { PROGRAM_NAME } from "@mendcode/program"
import { sameDir } from "@mendcode/program/data-dir"
import type { PaneChild, PaneFacts } from "./herdr"
import { callerCapabilities, guardClient, originCapabilities, originRefusal, startedBySession } from "./agent-origin"
import { AGENT_SHELL_ENV, BOT_HOME_CAPABILITY, setBuildChannel } from "@mendcode/protocol/wire"
import { EXTENSION_DIALOGS_CAPABILITY } from "@mendcode/extension-api"
import { claimExtensionFault } from "./extensions/fault"

/** The product version shown on the home screen. */
const CLI_VERSION = packageJson.version
// Features that are on by default only in some release channels (graph_autopilot) read the channel of this binary.
setBuildChannel((await import("@mendcode/upgrade/releases")).buildChannelOf(CLI_VERSION))
// Windows: `upgrade` renames the running program to `mendcode.exe.old`; the next start, once nothing runs from it any more, removes it.
if (process.platform === "win32" && /^[A-Za-z]:[\\/]~BUN[\\/]/.test(Bun.main)) { try { (await import("node:fs")).rmSync(`${process.execPath}.old`, { force: true }) } catch { /* an older program is still running from it */ } }

let globalOptions: ReturnType<typeof parseGlobalOptions>
try { globalOptions = parseGlobalOptions(process.argv.slice(2)) } catch (error) {
  process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(64)
}
const log = cliLogger(globalOptions, process.stderr)
/** The data directory a command works on, as the session mark names it. */
const originDir = (dir?: string) => path.resolve(dir ?? envDataDir())
/**
 * Started from a session's own shell against the daemon that session runs under: what only the user decides stops here
 * (docs/permissions.md). `anywhere`: the command changes this installation, whatever data directory it names.
 */
function refuseFromSession(dir: string | undefined, what: string, anywhere = false) {
  if (!(anywhere ? process.env[AGENT_SHELL_ENV] : startedBySession({ env: process.env, dir: originDir(dir) }))) return
  process.stderr.write(`error: ${originRefusal({ argv: process.argv.slice(2), what })}\n`)
  process.exit(1)
}
const rawArgv = globalOptions.args
/** `--safe-mode` / MENDCODE_SAFE_MODE=1: a pure start that also leaves out profiles, shell hooks, MCP and project tools (docs/tiers.md). */
const safeMode = globalOptions.safeMode === true || process.env.MENDCODE_SAFE_MODE === "1"
const pure = globalOptions.pure === true || safeMode
try {
  const server = parseServerCommand(rawArgv)
  if (server) {
    if (server.help) { process.stdout.write(HTTP_USAGE); process.exit(0) }
    refuseFromSession(server.dir, "opens an HTTP server on the data directory")
    // The daemon runs in this process: it restarts once, in place, without a Claude Code shell's session variables (inherited-env.ts).
    await restartWithoutHostSessionEnv({ log: (line) => process.stderr.write(`${line}\n`) })
    const { launchHttpServer } = await import("@mendcode/daemon/http-launch")
    await launchHttpServer({ ...server, dir: server.dir!, ...(globalOptions.logLevel ? { logLevel: globalOptions.logLevel } : {}) })
    await new Promise(() => {})
  }
} catch (error) {
  process.stderr.write(`error: ${error instanceof Error ? error.message : "HTTP server setup failed"}\n${HTTP_USAGE}`)
  process.exit(64)
}
// `gateway …` (Domain mode, docs/gateway.md) runs without a local daemon; the package loads only for this word.
if (rawArgv[commandIndex(rawArgv)] === "gateway") {
  const { runGatewayCli } = await import("../../../packages/gateway/src/cli")
  process.exit(await runGatewayCli(rawArgv.slice(commandIndex(rawArgv) + 1), { out: process.stdout, err: process.stderr }))
}
let transportFlags: ReturnType<typeof parseRemoteFlags>
/** Set when an HTTPS attach has no token and this data dir holds gateway pairings: the attach signs for short tokens instead. */
let gatewayDataDir: string | undefined
try {
  // Saved remotes (`mendcode remote add`): read only when the file exists or a flag names one.
  const profileDir = path.resolve(dataDirFlag(rawArgv) ?? envDataDir())
  // Token and saved-remote administration run without connecting to or launching a daemon.
  if (rawArgv.includes("remote")) {
    // `remote login|logout URL`: device pairing with a gateway (passkey approval); loaded only for these words.
    if (rawArgv.some((token) => token === "login" || token === "logout")) {
      const { parseLoginCommand, runLoginCommand } = await import("./gateway-login")
      const login = parseLoginCommand(rawArgv, profileDir)
      if (login) {
        refuseFromSession(profileDir, "pairs this machine with a gateway")
        process.exit(await runLoginCommand(login, process.stdout))
      }
    }
    // `remote setup|pair|unpair`: SSH provisioning of a host; the module loads only for these words.
    if (rawArgv.some((token) => token === "setup" || token === "pair" || token === "unpair")) {
      const { parseSetupCommand, runSetupCommand } = await import("./remote-setup")
      const setup = parseSetupCommand(rawArgv, profileDir)
      if (setup) {
        if (!setup.dryRun) refuseFromSession(setup.dir, "provisions a remote host")
        process.exit(await runSetupCommand(setup, process.stdout))
      }
    }
    // `remote code ...`: git handoff and opt-in live sync of a project; lazy like the setup module.
    if (rawArgv.includes("code")) {
      const { parseCodeCommand, runCodeCommand } = await import("./remote-code")
      const code = parseCodeCommand(rawArgv, profileDir)
      if (code) {
        if (!code.dryRun && !(code.action === "live" && (code.sub === "list" || code.sub === "status"))) refuseFromSession(code.dir, "pushes code or syncs files between machines")
        process.exit(await runCodeCommand(code, process.stdout))
      }
    }
    const { parseProfileCommand, runProfileCommand } = await import("./remote-profiles")
    const profileCommand = parseProfileCommand(rawArgv, profileDir)
    if (profileCommand) {
      if (profileCommand.action !== "list") refuseFromSession(profileCommand.dir, "changes where this terminal connects")
      runProfileCommand(profileCommand, process.stdout)
      process.exit(0)
    }
    const command = parseTokenCommand(rawArgv)
    if (command) {
      if (command.action !== "list") refuseFromSession(command.dir, "creates or revokes remote access")
      await runTokenCommand(command, process.stdout)
      process.exit(0)
    }
  }
  let transportArgs = rawArgv
  if (rawArgv.some((token) => token === "--local" || token === "--remote" || token.startsWith("--remote=")) || existsSync(path.join(profileDir, "remotes.json"))) {
    const { chooseRemote, defaultProbes } = await import("./remote-profiles")
    const choice = await chooseRemote({ args: rawArgv, dir: profileDir, probes: defaultProbes })
    transportArgs = choice.args
    if (choice.note) process.stderr.write(`${choice.note}\n`)
  }
  transportFlags = parseRemoteFlags(transportArgs)
  const attach = transportFlags.remote
  if (attach && "httpUrl" in attach && attach.tls && !attach.tokenFile && !("password" in attach && attach.password) && !process.env.MENDCODE_TOKEN && existsSync(path.join(profileDir, "remote", "gateway"))) gatewayDataDir = profileDir
} catch (error) {
  process.stderr.write(`error: ${error instanceof Error ? error.message : "remote setup failed"}\n`)
  process.exit(64)
}
const argv = transportFlags.args
const remote = transportFlags.remote ? await gatewayOrToken(transportFlags.remote) : undefined
async function gatewayOrToken(flags: NonNullable<typeof transportFlags.remote>) {
  if (gatewayDataDir && "httpUrl" in flags) {
    const login = await import("./gateway-login")
    try {
      if (login.readGatewayProfile(gatewayDataDir, login.gatewayOrigin(flags.httpUrl))) return login.gatewayTransport({ ...flags, ...(flags.caFile ? { ca: (await import("node:fs")).readFileSync(flags.caFile, "utf8") } : {}) }, gatewayDataDir)
    } catch (error) { process.stderr.write(`error: ${error instanceof Error ? error.message : "gateway attach failed"}\n`); process.exit(64) }
  }
  return remoteTransport(flags, process.env)
}
const remoteAttach = Boolean(remote || transportFlags.socketPath)
const traceEnabled = globalOptions.trace ?? process.env.MENDCODE_TRACE === "1"
if (traceEnabled && remoteAttach) {
  process.stderr.write("error: --trace is local-only\n")
  process.exit(64)
}
if (globalOptions.approve === true && remoteAttach) {
  process.stderr.write("error: --approve is local-only; trust a remote project on its own machine\n")
  process.exit(64)
}
// `dev` starts the checkout's own CLI on a separate data directory and never connects to the main daemon (docs/dev-mode.md). Loaded on demand.
if (argv[0] === "dev") {
  const dev = await import("./dev-mode")
  const parsed = dev.parseDev(argv)
  if (typeof parsed === "string") { process.stderr.write(`error: ${parsed}\n${dev.DEV_USAGE}`); process.exit(64) }
  process.exit(await dev.runDev(parsed, {
    env: process.env, cwd: process.cwd(), out: process.stdout, err: process.stderr, execPath: process.execPath, main: Bun.main, which: Bun.which,
    own: path.resolve(import.meta.dir, "../../.."),
    spawn: ({ command, env, cwd }) => runInherited({ command, env, cwd }),
  }))
}
// A superset of the parser's aliases: flags and their values are still interpreted by the same parser.
if (argv.includes("daemon") || argv.includes("service")) {
  const { createDaemonServiceCli, DAEMON_USAGE, parseDaemonService } = await import("./daemon-service")
  let daemonService: DaemonServiceCommand | undefined
  try { daemonService = parseDaemonService(argv) } catch (error) {
    process.stderr.write(`error: ${error instanceof Error ? error.message : "Invalid daemon command"}\n${DAEMON_USAGE}`)
    process.exit(64)
  }
  if (daemonService) {
    if (remoteAttach) { process.stderr.write("error: daemon lifecycle commands are local-only\n"); process.exit(64) }
    if (daemonService.help) { process.stdout.write(DAEMON_USAGE); process.exit(0) }
    if (!["status", "logs", "plan"].includes(daemonService.action)) refuseFromSession(daemonService.dir, "stops, starts or reinstalls the daemon every session runs under")
    const dir = path.resolve(daemonService.dir ?? envDataDir())
    const cwd = path.resolve(daemonService.cwd ?? process.cwd())
    const runtime = await import("../../../packages/daemon/src/user-service")
    const command = daemonCommand()
    if (command[0] === "bun") command[0] = process.execPath
    if (daemonService.remote) {
      // A listener that cannot start would crash-loop under the service manager: refuse here, with the same checks the daemon makes.
      try {
        const { remoteListenerConfig, validateRemoteListener } = await import("../../../packages/daemon/src/remote")
        const flags = daemonService.remote
        const value = (name: string) => flags[flags.indexOf(name) + 1]
        validateRemoteListener(remoteListenerConfig(dir, { ...(flags.includes("--listen") ? { listen: value("--listen")! } : {}), ...(flags.includes("--tls-cert") ? { tlsCert: value("--tls-cert")! } : {}), ...(flags.includes("--tls-key") ? { tlsKey: value("--tls-key")! } : {}) }))
      } catch (error) { process.stderr.write(`error: ${error instanceof Error ? error.message : "invalid listener"}\n`); process.exit(64) }
    }
    const options = { dir, cwd, command, ...(daemonService.engine ? { engine: daemonService.engine } : {}), ...(daemonService.remote ? { remote: daemonService.remote } : {}), ...(daemonService.serviceDir ? { serviceDir: daemonService.serviceDir } : {}) }
    const host = runtime.createUserService(options)
    process.exit(await createDaemonServiceCli({
      dir, cwd, host, out: process.stdout, err: process.stderr, now: Date.now, sleep: Bun.sleep, lockOwner: () => runtime.daemonLockOwner(dir), nice: niceOf,
      connect: async () => {
        const client = createClient({ ...(defaultLocalTransport() === "tcp" || readLocalEndpoint(dir) ? { localTcp: () => readLocalEndpoint(dir) } : { socketPath: path.join(dir, "mendd.sock") }), name: "daemon-control", reconnect: false, timeoutMs: 2000 })
        try { await client.connect(); return client } catch { client.close(); return undefined }
      },
      launch: async (remote) => { await runtime.launchUserDaemon(remote ? { ...options, remote } : options) },
      restarting: (on) => (on ? markRestart(dir) : clearRestart(dir)),
      foreground: async () => {
        // The daemon runs in this process: it restarts once, in place, without a Claude Code shell's session variables (inherited-env.ts).
        await restartWithoutHostSessionEnv({ log: (line) => process.stderr.write(`${line}\n`) })
        const daemonArgs = host.plan.programArguments.slice(command.length)
        process.argv = [process.execPath, "__daemon", ...(daemonService.listener ? [...daemonArgs.filter((arg) => arg !== "--local-only"), ...daemonService.listener] : daemonArgs)]
        await import("../../../packages/daemon/src/main")
        await new Promise<void>(() => {})
      },
      waitStopped: async () => {
        await waitForSocketGone(path.join(dir, "mendd.sock"), 5000)
        await waitForSocketGone(localEndpointPath(dir), 5000)
      },
    })(daemonService))
  }
}
// `view list|scaffold` writes files only: no daemon, no terminal.
if (argv[0] === "customize") {
  const args = argv.slice(1).filter((value, index, all) => value !== "--dir" && all[index - 1] !== "--dir" && !value.startsWith("--dir="))
  if (args.includes("--help")) { process.stdout.write(`${(await import("./help-text")).CUSTOMIZE_HELP}\n`); process.exit(0) }
  if (args[0] !== "restore" || args.some((value) => value.startsWith("--"))) {
    process.stderr.write("usage: mendcode customize restore [id] [--dir PATH] (local only)\n")
    process.exit(2)
  }
  const dir = arg("dir") ?? envDataDir()
  if (args[1]) refuseFromSession(dir, "restores the user's terminal settings")
  try {
    const { runProfileRestore } = await import("./profile-restore")
    process.stdout.write(runProfileRestore(dir, args.slice(1)).text + "\n")
    process.exit(0)
  } catch (error) { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exit(1) }
}
const viewCommand = parseViewCommand(argv)
// A starter is this program's own template in a new file, so a session may write one; replacing a view the user already has (`--force`) stays the user's.
if (viewCommand?.action === "scaffold" && viewCommand.force) refuseFromSession(viewCommand.dir, "replaces an extension view the user has")
if (viewCommand) process.exit(runViewCommand(viewCommand, { dataDir: viewCommand.dir ?? envDataDir(), out: process.stdout, err: process.stderr }))
// `emoji add|rm|list|pack …` works on the emoji files of the data directory: no daemon, no terminal. It loads only when named.
const emojiCommand = argv.includes("emoji") ? (await import("./emoji-command")).parseEmojiCommand(argv) : undefined
if (emojiCommand) process.exit(await (await import("./emoji-command")).runEmojiCommand(emojiCommand, { dataDir: envDataDir(), out: process.stdout, err: process.stderr }))
const toolDesignCommand = parseToolDesignCommand(argv)
// The file is this program's own template in a new name, like a view starter; replacing one the user has (`--force`) stays the user's.
if (toolDesignCommand && toolDesignCommand.force) refuseFromSession(toolDesignCommand.dir, "replaces a tool design the user has")
if (toolDesignCommand) process.exit(await runToolDesignCommand(toolDesignCommand, { dataDir: toolDesignCommand.dir ?? envDataDir(), out: process.stdout, err: process.stderr }))
// `docs [topic]` prints a reference card of this version from the binary and local files; a daemon is asked only when one already runs. The cards load on demand.
const docsCommand = argv.includes("docs") ? (await import("./docs-args")).parseDocsCommand(argv) : undefined
if (docsCommand) process.exit(await (await import("./docs-run")).runDocsCommand(docsCommand, { dataDir: docsCommand.dir ?? envDataDir(), cwd: process.cwd(), out: process.stdout, err: process.stderr }))
// `usage --quota` reads the quota windows a running daemon already holds: no daemon is started and no provider is asked.
if (argv.includes("usage") && argv.includes("--quota")) {
  const { parseUsageQuota, runUsageQuota } = await import("./usage-quota")
  const quotaCommand = parseUsageQuota(argv)
  if (quotaCommand && remoteAttach) { process.stderr.write("error: usage --quota is local-only\n"); process.exit(64) }
  if (quotaCommand) process.exit(await runUsageQuota(quotaCommand, { dataDir: envDataDir(), out: process.stdout, err: process.stderr }))
}
// `profile new|check` work on profile folders only: no daemon, no terminal.
const packageFileCommand = parsePackageFileCommand(argv)
if (packageFileCommand) process.exit(await runPackageFileCommand(packageFileCommand, { cwd: process.cwd(), version: CLI_VERSION, out: process.stdout, err: process.stderr }))
function arg(name: string) {
  const inline = argv.find((token) => token.startsWith(`--${name}=`))
  if (inline !== undefined) return inline.slice(name.length + 3)
  const index = argv.indexOf(`--${name}`)
  return index >= 0 ? argv[index + 1] : undefined
}
const flag = (name: string) => argv.includes(`--${name}`)
const VALUE_FLAGS = new Set(["--dir", "--engine", "--session", "--format", "--compat"])
const compat = arg("compat") === COMPAT
if ((flag("compat") || arg("compat") !== undefined) && !compat) {
  process.stderr.write(`error: --compat must be ${COMPAT}\n`)
  process.exit(64)
}
/** `--format json` is v1's spelling of `--json`. */
const wantsJson = flag("json") || arg("format") === "json" || compat
function positional() {
  const out: string[] = []
  for (let i = 0; i < argv.length; i++) {
    if (VALUE_FLAGS.has(argv[i]!)) i++
    else if (!argv[i]!.startsWith("--")) out.push(argv[i]!)
  }
  return out
}

if (remoteAttach && ["acp", "app-server", "upgrade", "migrate-v1", "uninstall", "update"].includes(positional()[0] ?? "")) {
  process.stderr.write("error: acp, app-server, upgrade, update, migrate-v1 and uninstall are local-only commands\n")
  process.exit(64)
}

// Local uninstall reviews ownership before any daemon connection or startup.
const uninstall = argv.includes("uninstall") ? await import("@mendcode/upgrade/uninstall-args") : undefined
if (uninstall?.isUninstallCommand(argv)) {
  const parsed = uninstall.parseUninstallArgs(argv)
  if (!parsed.ok) {
    process.stderr.write(`error: ${parsed.message}\n${uninstall.UNINSTALL_USAGE}\n`)
    process.exit(64)
  }
  if (!parsed.command.dryRun && !parsed.command.help) refuseFromSession(parsed.command.dir, "removes this installation", true)
  const { runUninstallCommand } = await import("@mendcode/upgrade/uninstall")
  process.exit(await runUninstallCommand(parsed.command, {
    out: process.stdout, err: process.stderr, env: process.env, home: homedir(), defaultDir: DEFAULT_DIR, platform: process.platform,
    ...(/^(\/\$bunfs\/|[A-Za-z]:[\\/]~BUN[\\/])/.test(Bun.main) ? { runningBinary: process.execPath } : {}),
    ...(process.stdin.isTTY && process.stdout.isTTY && !parsed.command.json ? { confirm: async (plan: import("@mendcode/upgrade/uninstall").UninstallPlan) => (await import("./ui/uninstall-prompt")).terminalUninstallPrompt(plan) } : {}),
    ...(process.stdin.isTTY && process.stdout.isTTY && !parsed.command.json ? { review: async (plan: import("@mendcode/upgrade/uninstall").UninstallPlan, dryRun: boolean) => { await (await import("./ui/uninstall-prompt")).terminalUninstallPrompt(plan, dryRun) } } : {}),
  }))
}

// `upgrade` replaces the installed binary: it never starts or stops a daemon, so it runs before any connection.
// The module loads on demand to keep it out of the startup graph.
const upgrade = argv.includes("upgrade") || argv.includes("update") ? await import("@mendcode/upgrade") : undefined
if (upgrade?.isUpgradeCommand(argv)) {
  if (remoteAttach) {
    process.stderr.write("error: upgrade and update are local-only commands\n")
    process.exit(64)
  }
  const parsed = upgrade.parseUpgradeArgs(argv)
  if (!parsed.ok) {
    process.stderr.write(`error: ${parsed.message}\n${upgrade.UPGRADE_USAGE}\n`)
    process.exit(upgrade.UPGRADE_EXIT.usage)
  }
  if (!parsed.command.check && !parsed.command.inspect && !parsed.command.help) refuseFromSession(parsed.command.dir, "replaces the installed program", true)
  const { createNodePorts } = await import("@mendcode/upgrade/io")
  process.exit(
    await upgrade.runUpgradeCommand(parsed.command, {
      ports: createNodePorts(),
      out: process.stdout,
      err: process.stderr,
      env: process.env,
      home: homedir(),
      defaultDir: DEFAULT_DIR,
      currentVersion: CLI_VERSION,
      platform: { os: process.platform, arch: process.arch },
      ...(/^(\/\$bunfs\/|[A-Za-z]:[\\/]~BUN[\\/])/.test(Bun.main) ? { runningBinary: process.execPath } : {}),
    }),
  )
}

// `migrate-v1` imports legacy MendCode history into an explicit MendCode data dir: it opens the target store itself
// (and refuses while a daemon holds it), so it runs before any connection. Loaded on demand like `upgrade`.
const migrate = argv.includes("migrate-v1") ? await import("@mendcode/migrate") : undefined
if (migrate?.isMigrateCommand(argv)) {
  const parsed = migrate.parseMigrateArgs(argv)
  if (!parsed.ok) {
    process.stderr.write(`error: ${parsed.message}\n${migrate.MIGRATE_USAGE}\n`)
    process.exit(migrate.MIGRATE_EXIT.usage)
  }
  refuseFromSession(parsed.command.dir, "imports history into the data directory")
  process.exit(await migrate.runMigrateCommand(parsed.command, { out: process.stdout, err: process.stderr, home: homedir() }))
}

// The subcommand parsers and runners (automation.ts and everything it reaches) load only when there is something to parse: a
// plain `mendcode` opens the terminal without evaluating them.
const automationArgv = globalOptions.offline ? [...argv, "--offline"] : argv
const automationModule = automationArgv.length && !launchesWithoutCommand(argv) ? await import("./automation") : undefined
const automation: ParseResult = automationModule?.parseAutomation(automationArgv) ?? { ok: "none" }
const automationApi = async () => automationModule ?? await import("./automation")
if (automation.ok === true && automation.command.kind === "storage" && automation.command.offline) {
  if (remoteAttach) { process.stderr.write("error: offline storage compaction is local-only\n"); process.exit(64) }
  if (!automation.command.dryRun) refuseFromSession(arg("dir"), "rewrites the stored sessions")
  if (automation.command.thaw) {
    try {
      const { thawStorage } = await import("../../../packages/daemon/src/storage-thaw")
      const restored = await thawStorage(path.resolve(automation.command.dir ?? envDataDir()))
      process.stdout.write(wantsJson ? `${JSON.stringify(restored)}\n` : `Restored ${restored.messages} messages, ${restored.images} images, ${restored.claude} Claude chats. New packing is off.\n`)
      process.exit(0)
    } catch (error) {
      process.stderr.write(`[COLD]: ${error instanceof Error ? error.message : "restore failed"}\n`)
      process.exit(1)
    }
  }
  if (automation.command.moveDir) {
    try {
      const { moveStoredDirectories } = await import("@mendcode/daemon/move-session-dirs")
      const result = moveStoredDirectories({ dir: arg("dir")!, ...automation.command.moveDir, dryRun: automation.command.dryRun })
      const moved = Object.entries(result.moved).map(([table, count]) => `${table} ${count}`).join(", ") || "nothing"
      process.stdout.write(wantsJson ? `${JSON.stringify(result)}\n` : `${result.dryRun ? "preview" : "moved"}: ${result.from} → ${result.to} · ${moved}${result.backup ? ` · backup ${result.backup}` : ""}\n`)
      process.exit(0)
    } catch (error) {
      process.stderr.write(`error: ${error instanceof Error ? error.message : "moving folders failed"}\n`)
      process.exit(1)
    }
  }
  try {
    const { compactOfflineStorage } = await import("@mendcode/daemon/storage-compact")
    const result = compactOfflineStorage({ dir: arg("dir")!, dryRun: automation.command.dryRun })
    process.stdout.write(wantsJson ? `${JSON.stringify(result)}\n` : `${result.dryRun ? "preview" : "compacted"}: ${result.pageSize} → ${result.targetPageSize} byte pages · ${result.beforeBytes} → ${result.afterBytes} bytes${result.backup ? ` · backup ${result.backup}` : ""}\n`)
    process.exit(0)
  } catch (error) {
    process.stderr.write(`error: ${error instanceof Error ? error.message : "offline compaction failed"}\n`)
    process.exit(1)
  }
}
// `worktrees add` makes the worktree here and asks the daemon nothing: it neither starts one nor connects to one.
if (!remoteAttach && automation.ok === true && automation.command.kind === "worktrees" && automation.command.action === "add") {
  const unused = async (): Promise<never> => { throw new Error("[CLI]: worktrees add needs no daemon") }
  const code = await (await automationApi()).runAutomation(automation.command, {
    client: { send: unused, subscribe: unused },
    listen: () => {},
    out: process.stdout,
    err: process.stderr,
    cwd: process.cwd(),
    env: process.env,
    now: Date.now,
    onInterrupt: () => {},
  })
  await (await import("./exit-flushed")).exitFlushed(code)
}
if (remoteAttach && automation.ok === true && (automation.command.kind.startsWith("github.") || automation.command.kind === "pr" || automation.command.kind === "pr.setup")) {
  process.stderr.write("error: GitHub and PR commands are local-only\n")
  process.exit(64)
}
let startup: Startup | undefined
let project = process.cwd()
let runPrompt = ""
let runOutput: RunOutput | undefined
if (automation.ok === "none") {
  try {
    startup = parseStartup(argv)
    startup.offline ||= globalOptions.offline === true
    if (startup.help) { process.stdout.write(STARTUP_USAGE); process.exit(0) }
    if (startup.isolated && remoteAttach) throw new Error("--isolated cannot attach to another daemon")
    if (remoteAttach && (startup.kind === "acp" || startup.kind === "app-server")) throw new Error(`${startup.kind} is local-only`)
    if (remoteAttach && startup.files.length) throw new Error("file attachments disabled while remote")
    if (startup.project && !remoteAttach) {
      project = await realpath(path.resolve(process.env.PWD ?? process.cwd(), startup.project))
      if (!(await stat(project)).isDirectory()) throw new Error("project path is not a directory")
    }
    if (startup.kind === "run") {
      const message = startup.words.join(" ")
      // With a message, a stdin that never speaks must not hold the run: see run-stdin.ts for the rule.
      const piped = process.stdin.isTTY ? { text: "", skipped: false } : await readPipedStdin({ stream: Bun.stdin.stream(), wait: message && !startup.waitStdin ? "first-byte" : "end" })
      if (piped.skipped) process.stderr.write(`stdin: nothing arrived in ${STDIN_FIRST_BYTE_MS / 1000} s, continuing with the message alone (pass - to wait for stdin)\n`)
      runPrompt = [message, piped.text.trim()].filter(Boolean).join("\n").trim()
      if (!runPrompt && !startup.command && !startup.files.length) throw new Error("run needs a message, stdin, --command or --file")
      runOutput = await loadRunOutput({ ...(startup.outputSchema ? { schemaFile: startup.outputSchema } : {}), ...(startup.outputFile ? { outputFile: startup.outputFile } : {}), cwd: process.cwd() })
    }
  } catch (error) {
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n${STARTUP_USAGE}`)
    process.exit(64)
  }
}
/**
 * An isolated run owns a temporary daemon, so a SIGTERM/SIGINT must always end in `finish` (daemon stopped, exit 0), also when it
 * lands while that daemon is still starting or this process is still connecting (a slow machine: the Linux CI run took the default
 * kill, exit 143, and left the daemon behind). The signal is remembered here and acted on as soon as `finish` can reach the client.
 * The handlers are in place before the temporary directory exists: a signal sent the moment it appears would otherwise still be the default kill.
 */
let isolatedStopRequested = false
let stopIsolated: (() => void) | undefined
if (startup?.isolated) {
  const request = () => {
    if (isolatedStopRequested) return
    isolatedStopRequested = true
    stopIsolated?.()
  }
  process.once("SIGTERM", request)
  process.once("SIGINT", request)
}
const isolatedDir = startup?.isolated ? await mkdtemp(path.join(tmpdir(), "mendcode-isolated-")) : undefined
const daemonDataDir =isolatedDir ?? startup?.dataDir ?? (automation.ok === true && (automation.command.kind.startsWith("session.") || automation.command.kind.startsWith("catalog.") || automation.command.kind.startsWith("theme.") || automation.command.kind.startsWith("agent.") || ["db", "debug", "debug.wait"].includes(automation.command.kind) || automation.command.kind.startsWith("github.") || automation.command.kind === "pr" || automation.command.kind === "pr.setup") ? automation.command.dir : arg("dir"))
const daemonOptions = {
  ...(daemonDataDir ? { dir: daemonDataDir } : {}),
  ...(arg("engine") ? { engine: arg("engine")! } : {}),
  cwd: project,
  ...(globalOptions.logLevel ? { logLevel: globalOptions.logLevel } : {}),
  printLogs: globalOptions.printLogs,
  pure,
  ...(safeMode ? { safeMode: true } : {}),
  trace: false,
}

// Automation subcommands (session/memory/loop/usage/help): usage errors and help never need a daemon.
if (compat && automation.ok === "none" && startup?.kind !== "run") {
  process.stdout.write(`${JSON.stringify(compatEnvelope({ kind: "error", command: "usage", error: { code: "usage", message: "--compat requires an automation command or run" } }))}\n`)
  process.exit(64)
}
if (automation.ok === false) {
  if (compat) process.stdout.write(`${JSON.stringify(compatEnvelope({ kind: "error", command: automation.topic ?? "usage", error: { code: "usage", message: automation.message } }))}\n`)
  else process.stderr.write(`error: ${automation.message}\n${(await automationApi()).helpText(automation.topic)}`)
  process.exit(64)
}
if (automation.ok === true && automation.command.kind === "help") {
  const topic = automation.command.topic
  process.stdout.write(topic && ["tui", "run", "attach", "acp", "app-server", "pet"].includes(topic) ? STARTUP_USAGE : (await automationApi()).helpText(topic))
  process.exit(0)
}
if (automation.ok === true && (automation.command.kind === "version" || automation.command.kind === "completion")) {
  process.stdout.write(automation.command.kind === "version" ? `${(await import("@mendcode/upgrade/releases")).versionLine(CLI_VERSION)}\n` : (await import("./support-output")).completionScript(automation.command.shell))
  process.exit(0)
}
if (automation.ok === true) {
  if (automation.command.kind === "generate" && automation.command.backend === "httpapi") {
    const { loadHttpApi, renderHttpApi } = await import("./generate-httpapi")
    const text = renderHttpApi({ spec: await loadHttpApi({ contract: automation.command.contract === true }), json: automation.command.json, compat: automation.command.compat, schema: (await automationApi()).SCHEMA, now: Date.now() })
    // The document exceeds a pipe's buffer: exit only after the write is flushed.
    await new Promise<void>((resolve) => process.stdout.write(text, () => resolve()))
    process.exit(0)
  }
}
/** Whether this terminal was started by a session of the daemon it is about to talk to. */
const fromSession = !remoteAttach && startedBySession({ env: process.env, dir: originDir(daemonDataDir) })
if (flag("restart-daemon") && !remoteAttach) refuseFromSession(daemonDataDir, "stops the daemon every session runs under")
// A session never starts or drives another session with approvals off: that would be more authority than it has.
if (!remoteAttach && (flag("approve") || flag("dangerously-skip-permissions"))) refuseFromSession(daemonDataDir, "starts or drives a session with approvals off")
if (flag("restart-daemon")) {
  const stopped = await terminateDaemon(daemonDataDir, { report: (message) => process.stderr.write(`${message}\n`) })
  // On its own it restarts the daemon and ends; the terminal opens with the next `mendcode`. With a command (`run`, ...) that command goes on.
  if (startup?.kind === "tui") {
    try {
      const started = await ensureDaemon({ dir: daemonDataDir ?? envDataDir() })
      process.stdout.write(`${stopped ? "daemon restarted" : "daemon started"}${started.started ? "" : " (already running)"}\n`)
    } catch (error) {
      process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`)
      process.exit(1)
    }
    process.exit(0)
  }
}

/**
 * Solo mode (solo.ts): an interactive local terminal that finds no daemon runs it in this process. Decided once, at the
 * first connection: `--process`, `MENDCODE_PROCESS` and the saved profile's `processMode` (default `auto`) choose; a daemon
 * that is already running (or an installed user service) keeps the separate-process shape.
 */
const launchProfile = startup?.kind === "tui" && !remoteAttach ? readTuiProfile(daemonDataDir ?? envDataDir()) : undefined
// A replaceable terminal (custom-tui.ts, docs/build-your-own-tui.md): the user's own program runs instead of the built-in one. Opt-in only.
// `--pure` and `--safe-mode` leave the saved profile and MENDCODE_TUI out, so a broken terminal program can always be got past;
// only a `--tui` typed on the same command line still runs.
const savedTui = pure ? undefined : launchProfile?.tuiCommand
const envTui = pure ? undefined : process.env.MENDCODE_TUI
const customTui = launchProfile && !startup?.prompt && !startup?.initialMessage && (globalOptions.tuiCommand || envTui || savedTui)
  ? await import("./custom-tui") : undefined
const customTuiCommand = customTui?.resolveTuiCommand({ flag: globalOptions.tuiCommand, env: envTui, profile: savedTui })
if (customTui && customTuiCommand) {
  process.stderr.write(`mendcode: custom terminal (tuiCommand): ${customTuiCommand}\n`)
  process.exit(await customTui.runCustomTui({ command: customTuiCommand, dir: daemonDataDir ?? envDataDir(), project, ...(startup?.session ? { session: startup.session } : {}), ensure: () => ensureDaemon(daemonOptions) }))
}
const processMode = launchProfile
  ? resolveProcessMode({ flag: globalOptions.processMode, env: process.env.MENDCODE_PROCESS, profile: launchProfile.processMode })
  : "daemon"
let soloPending = startsSolo({ mode: processMode, interactive: startup?.kind === "tui", remote: remoteAttach, explicitSocket: Boolean(transportFlags.socketPath), printLogs: globalOptions.printLogs })
/** A one-shot client that waits on a turn (`run`, `session send --wait`, `session wait`): it ends with its parent and never starts a daemon after losing its own (headless-guard.ts). */
const headlessWait = !remoteAttach && (startup?.kind === "run" || (automation.ok === true && (automation.command.kind.startsWith("session.") || automation.command.kind === "agent.bot-send")))
/** The exit of a headless wait whose parent died: a hang-up's code, as a closed terminal gives. */
const EXIT_ORPHANED = 129
/** The JIT options this terminal started with, dropped from its environment: `/restart` passes them on so the new process needs no restart of its own. */
let startedLean: Record<string, string> = {}
// A compiled interactive terminal restarts itself once, in place (`execve`: same pid, same terminal), with fewer JIT tiers: they are
// read from the environment before any code runs (launcher.ts `LEAN_JIT`). Nothing has been drawn or connected yet.
if (startup?.kind === "tui" && /^(\/\$bunfs\/|[A-Za-z]:[\\/]~BUN[\\/])/.test(Bun.main)) {
  const { leanClientEnv, forgetLeanJit, liveDaemon } = await import("./launcher")
  // Solo is only a wish until the first connection: with a daemon already running this terminal only draws.
  const hosts = soloPending && !(await liveDaemon(daemonDataDir ?? envDataDir()))
  const lean = leanClientEnv(process.env)
  // A terminal that will host the daemon also leaves a Claude Code shell's session variables behind in that restart (inherited-env.ts);
  // it keeps its tuios pane's, being that pane.
  const inherited = hosts ? hostSessionEnvNames(process.env, { pane: false }) : []
  const next = inherited.length ? withoutHostSessionEnv(lean ?? process.env, { pane: false }) : lean
  if (inherited.length) log("INFO", droppedEnvLog(inherited)!)
  if (next) (await (await import("./relaunch")).selfExec())?.(process.execPath, process.argv.slice(2), next)
  startedLean = forgetLeanJit()
}
/**
 * The terminal's own modules (the app, the screen and every view they draw, about 240 modules) load only for the TUI and only
 * after the restart above: the process that restarts and every scripted command never parse them. They load while this
 * process connects.
 */
const loadTerminalModules = () => Promise.all([import("./ui/app"), import("./ui/screen"), import("./ui/resize-frames"), import("./ui/keyboard-protocol"), import("./ui/keyboard-layout"), import("./ui/crash"), import("./ui/theme"), import("./ui/theme-files"), import("./view/transcript"), import("./view/accessible")])
const terminalModules = startup?.kind === "tui" ? loadTerminalModules() : undefined
/** The daemon this process hosts, while it does. */
let soloHost: import("./solo").SoloHost | undefined

type Listener = { onEvent(event: SessionEvent): void }
let listener: Listener | undefined
/** Automation commands that wait for pushes (`workflow start --wait`) take global events before the TUI would. */
let globalListener: ((event: GlobalEvent) => void) | undefined
let app: ReturnType<typeof CreateApp> | undefined
const earlyGlobals: GlobalEvent[] = []
/** The opening chat's sub-agents, asked for with its window; a sub-agent that changes before the app takes the answer makes it stale. */
let openingTasks: ReturnType<ReturnType<typeof createClient>["send"]> | undefined

/** Settles once a daemon that was asked to stop has released its socket; a reconnect must not land on the dying one. */
let pendingStop: Promise<void> = Promise.resolve()
/**
 * What the start has to say while it waits. A terminal `/restart` replaced still shows the previous process's frame on the
 * alternate screen: a line written there would land in the middle of that frame, so it goes on the frame's last row instead.
 * A terminal that ran inline left no frame (`RELAUNCHED_INLINE_ENV`), and its stderr line goes where the chat was.
 */
const RELAUNCHED_INLINE_ENV = "MENDCODE_RELAUNCHED_INLINE"
/** The chat's view the replaced terminal handed over (relaunch.ts `RELAUNCH_VIEW_ENV`), read once the session is known; never passed on to the daemon this start may launch. */
const handedView = process.env.MENDCODE_RELAUNCH_VIEW
delete process.env.MENDCODE_RELAUNCH_VIEW
const startNote = (await import("./connect-patiently")).startNoteWriter({ handingOver: process.env.MENDCODE_RELAUNCHED !== undefined && process.env[RELAUNCHED_INLINE_ENV] !== "1" && startup?.kind === "tui", out: process.stdout, err: process.stderr })
async function daemonBackOrExit() {
  const { awaitDaemon } = await import("./headless-guard")
  const { liveDaemon } = await import("./launcher")
  const up = await awaitDaemon({ live: () => liveDaemon(daemonDataDir ?? envDataDir()) })
  if (up) return up
  process.stderr.write("error: the daemon stopped and none came back; a headless run does not start one. The session keeps what was done (mendcode session attach)\n")
  process.exit(1)
}
async function connect(after?: number) {
  log("DEBUG", "connecting to daemon")
  const hostSolo = soloPending
  soloPending = false
  const local = transportFlags.socketPath || remote ? undefined : await (await import("./connect-patiently")).startPatiently({
    start: () => ensureDaemon({ ...daemonOptions, ...(hostSolo ? { solo: true } : {}), ...(after ? { after } : {}), onWait: (note) => startNote.say(note) }),
    onWait: () => startNote.say("the daemon is slow to start; still waiting…"),
  })
  if (local?.host) soloHost = local.host
  const socketPath = transportFlags.socketPath ?? local?.socketPath ?? ""
  const build = () => createClient({
    ...(remote ? { remote } : local?.tcp ? { localTcp: () => readLocalEndpoint(local.dir) } : { socketPath }),
    // The hosted daemon is reached in memory while it lives; once it stops (/daemon restart) the client falls back to the socket of the daemon that replaces it.
    ...(soloHost ? { loopback: () => (soloHost && !soloHost.stopped ? soloHost.attach : undefined) } : {}),
    name: "mendcode",
    // The interactive terminal draws extension dialogs; a headless run, ACP or the app server never declares it, so a hook's dialog answers its default there at once.
    capabilities: [...(remoteAttach ? [] : [...originCapabilities({ env: process.env, dir: originDir(daemonDataDir) }), ...callerCapabilities(process.env), ...(startup?.kind === "tui" ? [EXTENSION_DIALOGS_CAPABILITY] : [])]), ...(startup?.kind === "acp" || startup?.kind === "app-server" ? [] : [BOT_HOME_CAPABILITY])],
    trace: traceEnabled,
    onEvent: (event) => (listener ?? app)?.onEvent(event),
    // The daemon pushes the last quota right after the handshake, before the app exists; keep it.
    onGlobal: (event) => {
      if (event.type === "task.changed") openingTasks = undefined
      return globalListener ? globalListener(event) : app ? app.onGlobal(event) : void earlyGlobals.push(event)
    },
    onConnection: (state) => app?.onConnection(state),
    // The schema detail of a command the daemon refused stays in the debug log; the user sees "daemon rejected X · /daemon restart".
    onRejected: ({ command, detail }) => log("DEBUG", `daemon rejected ${command}: ${detail}`),
    ...(remoteAttach ? {} : { buildId: computeBuildId() }),
    // A daemon that died (crash, kill) is started again instead of leaving the TUI reconnecting forever.
    // A headless wait never starts one: a daemon stopped on purpose stays stopped, and the run ends when none comes back.
    ...(remoteAttach ? {} : { beforeReconnect: headlessWait ? daemonBackOrExit : async () => { await pendingStop; return ensureDaemon(daemonOptions) } }),
  })
  const { connectPatiently, slowDaemonNote } = await import("./connect-patiently")
  const next = await connectPatiently({
    build,
    onWait: (attempt, error) => {
      log("WARN", `daemon slow to answer (attempt ${attempt}): ${error instanceof Error ? error.message : String(error)}`)
      if (attempt === 1) {
        const owner = remoteAttach ? undefined : inspectLockOwner({ dir: daemonDataDir ?? envDataDir() })
        startNote.say(slowDaemonNote(owner && owner.state !== "none" ? { pid: owner.pid, nice: niceOf(owner.pid) } : undefined))
      }
    },
  })
  if (fromSession) guardClient(next, process.argv.slice(2))
  if (pure) {
    const info = await next.send({ type: "daemon.info" })
    // --safe-mode implies --pure; the refusal names the flag that was typed.
    const typed = safeMode ? "--safe-mode" : "--pure"
    if (!info.ok || info.result?.extensionsEnabled !== false || (safeMode && info.result?.safeMode !== true)) {
      next.close()
      throw new Error(`${typed} requires a daemon started with ${typed}; use a separate --dir or --isolated`)
    }
  }
  log("INFO", "daemon connected")
  return { client: next, socketPath }
}

// A remote daemon that is not there (nothing listening, wrong port, TLS refused) is a plain error, never Bun's dump of the bundle.
const connectOrExit = (after?: number) => connect(after).catch(async (error: unknown) => {
  // The frame `/restart` left goes first, so the error is read on the shell's screen.
  startNote.leave()
  if (!remote) {
    // No daemon and none could start: a readable line before the terminal was touched (no raw mode, no alternate screen yet), not the bundle's source frame.
    process.stderr.write((await import("./connect-patiently")).startFailureMessage(error, daemonDataDir ?? envDataDir()))
    process.exit(69)
  }
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  process.stderr.write(`error: cannot reach the MendCode daemon at ${remote.hostname}:${remote.port}${code ? ` (${code})` : ""}: ${error instanceof Error ? error.message.replace(/^\[CLIENT\]: /, "") : String(error)}. On that machine it must run with mendcode daemon run --listen HOST:PORT.\n`)
  process.exit(69)
})
let { client, socketPath } = await connectOrExit()
// An orphaned headless wait (its shell or agent killed) ends: the turn goes on in the daemon, nobody reads this process any more.
if (headlessWait) (await import("./headless-guard")).watchParent({
  onOrphan: () => {
    try { process.stderr.write("mendcode: the process that started this run is gone; stopping (the session goes on in the daemon)\n") } catch { /* no one reads stderr either */ }
    void finish(EXIT_ORPHANED)
  },
})
let startupNotice = ""
// This process is the new build an open terminal restarted into (relaunch.ts): said once, and not passed on to anything it starts.
const relaunched = process.env.MENDCODE_RELAUNCHED
if (relaunched !== undefined) {
  delete process.env.MENDCODE_RELAUNCHED
  delete process.env[RELAUNCHED_INLINE_ENV]
  if (relaunched === "restart") startupNotice = "restarted"
}
let daemonOlder = false
/** A daemon is restarted for version skew once per run: a second mismatch means this terminal, not the daemon, is behind. */
let skewRestarts = 0
const expectedBuildId = remoteAttach ? "" : computeBuildId()
let stoppingPid: number | undefined
const freshness = remoteAttach ? "fresh" : await stopIfStale(client, expectedBuildId, { stopping: (pid) => { stoppingPid = pid }, slowed: () => !soloHost && slowedDaemon(daemonDataDir ?? envDataDir()) !== undefined })
if (freshness === "stopped") {
  skewRestarts++
  client.close()
  // Said to nobody: an idle daemon replaced by the build that is starting is housekeeping, with nothing for the user to do.
  // The new daemon starts now, beside the one stopping, and takes over the moment it lets go (launcher.ts `ensureDaemon({ after })`).
  if (stoppingPid === undefined) await waitForSocketGone(socketPath)
  ;({ client, socketPath } = await connectOrExit(stoppingPid))
} else if (freshness === "busy") daemonOlder = true
else if (freshness === "slowed") startupNotice = `the daemon runs at low priority (nice ${slowedDaemon(daemonDataDir ?? envDataDir())?.nice ?? "?"}) and is slow · /daemon restart`
else if (freshness === "legacy") startupNotice = "daemon outdated; run with --restart-daemon"

/** After a reconnect: the same check as at startup, so a daemon replaced behind this terminal's back is not trusted blindly. */
async function checkDaemonSkew(): Promise<"fresh" | "restarting" | "busy" | "legacy"> {
  if (client.daemonBuildId === expectedBuildId) return "fresh"
  if (skewRestarts > 0) return "busy"
  const result = await stopIfStale(client, expectedBuildId)
  if (result !== "stopped") return result === "slowed" ? "fresh" : result
  skewRestarts++
  pendingStop = waitForSocketGone(socketPath)
  return "restarting"
}

/** `/daemon restart`: an idle daemon stops now; a busy one once its running work ends. The client's own reconnect then starts the new one. */
async function restartDaemon(): Promise<{ ok: true; pending?: true } | { ok: false; message: string }> {
  const reply = await client.send({ type: "daemon.shutdown", whenIdle: true })
  if (!reply.ok) return { ok: false, message: reply.error.message }
  if ((reply.result as { pending?: boolean } | undefined)?.pending) return { ok: true, pending: true }
  pendingStop = waitForSocketGone(socketPath)
  return { ok: true }
}

/**
 * `/restart`: this terminal starts again from the installed build, on the same session. The daemon and the other terminals
 * keep running; a daemon older than the new build is restarted by the version check once it is idle. Only comes back when it could not.
 */
async function restartTerminal(): Promise<{ ok: false; message: string }> {
  const hosting = soloHost && !soloHost.stopped
  if (hosting) {
    // The daemon lives in this process: it may go only when no other session needs it.
    const status = await client.send({ type: "daemon.status" })
    const work = status.ok ? (status.result ?? {}) as { activeTurns?: number; backgroundJobs?: number } : undefined
    if (!work || work.activeTurns || work.backgroundJobs) return { ok: false, message: "this terminal runs the daemon and other work is running · /restart when it finishes" }
  }
  const { selfExec, binaryStamp } = await import("./relaunch")
  const exec = await selfExec()
  if (!exec || !app) return { ok: false, message: "this terminal cannot restart in place · reopen it" }
  // An install not announced yet (the watch looks every RELAUNCH_CHECK_MS) is a new build all the same.
  const update = newBuildInstalled || (launchedStamp !== undefined && binaryStamp(process.execPath) !== launchedStamp)
  // The new build has run once (`--version`) before anything here is torn down: one that cannot start leaves this terminal as it is.
  if (update) {
    const check = await installedBuildStarts()
    if (check === "failed") return { ok: false, message: "the new build did not start · this terminal stays on the running build" }
    if (check === "missing") return { ok: false, message: "the new build is not in place yet · /restart again in a moment" }
    if (check === "slow") return { ok: false, message: "the new build is still starting for the first time · /restart again in a moment" }
  }
  // Into a newer build the new process says it was updated (and names /whatsnew); otherwise that it restarted.
  await reopenTerminal(exec, update ? "update" : "restart", async () => {
    if (!hosting) return
    client.close()
    await soloHost!.stop()
  })
  return { ok: false, message: "could not restart" }
}

/**
 * Leaves the screen, saves drafts, stops extensions and the daemon (`stopDaemon`), then replaces this process with the same
 * session started again (`execve`: same pid, same terminal). Only returns when the system refused, and then exits.
 */
async function reopenTerminal(exec: (file: string, args: readonly string[], env: Record<string, string | undefined>) => void, reason: "update" | "restart", stopDaemon: () => Promise<void>) {
  const { relaunchArgs, RELAUNCHED_ENV, RELAUNCH_VIEW_ENV, encodeRelaunchView } = await import("./relaunch")
  const sessionId = app!.sessionId
  // Where the reader is, taken before the screen is left: the new process opens the chat on the same row.
  const handedView = encodeRelaunchView(sessionId, app!.relaunchView())
  // A compiled binary is the program; from source, bun runs the entry script again.
  const compiled = /^(\/\$bunfs\/|[A-Za-z]:[\\/]~BUN[\\/])/.test(Bun.main)
  const args = [...(compiled ? [] : [Bun.main]), ...relaunchArgs(process.argv.slice(2), { project, sessionId })]
  // The frame the new process starts from: the command gone from the prompt, its menu closed, the restart said over the prompt.
  // Without this the slash menu stayed drawn over the chat until the new process painted.
  app!.render()
  leaving = true
  // The new process enters again at once: the frame stays on screen until it paints over it.
  screen.leave(true)
  screen.releaseKeyboard()
  process.stdin.setRawMode?.(false)
  await Promise.all([draftsSaved(), extensionsStopped()])
  await stopDaemon()
  client.close()
  exec(process.execPath, args, { ...process.env, ...startedLean, [RELAUNCHED_ENV]: reason, [RELAUNCH_VIEW_ENV]: handedView, ...(altScreen ? {} : { [RELAUNCHED_INLINE_ENV]: "1" }) })
  // Only reached when the system refused to start the binary; the alternate screen was kept for the new process.
  if (altScreen) process.stdout.write(`${process.env.MENDCODE_TERMINAL_TITLE === "0" ? "" : "\x1b[23;0t"}\x1b[?25h\x1b[?1049l`)
  process.stderr.write(`mendcode: could not restart · reopen with: mendcode --session ${sessionId}\n`)
  process.exit(1)
}

let directory = remoteAttach ? client.daemonDirectory : project
if (remoteAttach && !directory) throw new Error("remote daemon did not report its project directory")
// --approve: the same project trust /trust and /tools set (project tools, extensions and hooks), given before anything runs.
if (globalOptions.approve === true) {
  const trusted = await client.send({ type: "tools.trust", directory: project, trusted: true })
  if (!trusted.ok) {
    process.stderr.write(`error: could not trust this project: ${trusted.error.message}\n`)
    process.exit(1)
  }
}
/** The terminal is closing and this process hosts the daemon: see `leaveSolo` for what stays, what exits and what is handed over. `hangup`: the terminal is gone, so nothing is printed. */
async function leaveSoloHost(hangup: boolean) {
  const host = soloHost
  if (!host || host.stopped) return
  const { leaveSolo } = await import("./solo")
  // The terminal may be gone: from here on a hangup must not end the work this process is finishing.
  process.on("SIGHUP", () => {})
  const interrupted = new Promise<void>((resolve) => {
    process.once("SIGINT", () => resolve())
    process.once("SIGTERM", () => resolve())
  })
  await leaveSolo({
    host,
    status: async () => { const reply = await client.send({ type: "daemon.status" }); return reply.ok ? reply.result : undefined },
    closeClient: () => client.close(),
    handOff: () => ensureDaemon(daemonOptions),
    interrupted,
    notify: (message) => { if (!hangup) try { process.stderr.write(`mendcode: ${message}\n`) } catch {} },
    sleep: Bun.sleep,
  }).catch((error: unknown) => log("ERROR", `solo exit: ${error instanceof Error ? error.message : String(error)}`))
}
async function finish(code: number) {
  if (isolatedDir) {
    await client.send({ type: "daemon.shutdown", force: true }).catch(() => undefined)
    // A separate daemon finishes stopping on its own; one in this process stops only while this process lives.
    for (let waited = 0; soloHost && !soloHost.stopped && waited < 5_000; waited += 20) await Bun.sleep(20)
  } else await leaveSoloHost(code === 129)
  client.close()
  // The restore sequences are already written; the process ends only once the terminal has taken them.
  await Promise.race([new Promise<void>((resolve) => { try { process.stdout.write("", () => resolve()) } catch { resolve() } }), Bun.sleep(200)])
  process.exit(code)
}
if (isolatedDir) {
  stopIsolated = () => void finish(0)
  if (isolatedStopRequested) stopIsolated()
}

// Settings the daemon ignored (invalid, unknown, unreadable project.json): a notice in the TUI, or a refusal to start under --strict-config. Local daemons only: the report reads local files.
if (!remoteAttach && (startup?.kind === "tui" || startup?.kind === "run" || globalOptions.strictConfig)) {
  const checked = await client.send({ type: "system.query", directory: directory!, operation: "config-layers" })
  const problems = checked.ok ? ((checked.result?.facts as { problems?: string[] } | undefined)?.problems ?? []) : []
  if (problems.length && globalOptions.strictConfig) {
    process.stderr.write(`error: --strict-config: ${problems.length} configuration problem${problems.length === 1 ? "" : "s"}\n${problems.map((line) => `  ${line}\n`).join("")}`)
    await finish(78)
  }
  if (problems.length && startup?.kind === "tui") startupNotice = [startupNotice, `config: ${problems[0]!}${problems.length > 1 ? ` (+${problems.length - 1} more, /debug-config)` : " (/debug-config)"}`].filter(Boolean).join(" · ")
}

if (automation.ok === true) {
  // A closed pipe (e.g. `| head`) ends the command quietly, like `run`.
  let checkedOutPr: import("@mendcode/protocol").PrCheckoutReport | undefined
  const quietOut = {
    write(text: string) {
      try {
        process.stdout.write(text)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EPIPE") process.exit(0)
        throw error
      }
    },
  }
  process.stdout.on("error", (error: NodeJS.ErrnoException) => process.exit(error.code === "EPIPE" ? 0 : 1))
  const code = await (await automationApi()).runAutomation(automation.command, {
    client,
    listen: (handler) => void (listener = handler ? { onEvent: handler } : undefined),
    listenGlobal: (handler) => void (globalListener = handler),
    out: quietOut,
    err: process.stderr,
    cwd: directory!,
    env: process.env,
    openPr: async (report) => { checkedOutPr = report },
    ...(remoteAttach ? { allowFiles: false, readJson: async () => { throw new Error("workflow files disabled while remote; use a workflow name") } } : {}),
    ...(process.env.HOME ? { home: process.env.HOME } : {}),
    now: Date.now,
    ...(process.stdin.isTTY && process.stdout.isTTY ? { prompt: async (request: import("./catalog-automation").CatalogPrompt) => request.title === "Export session" ? (await import("./session-transfer-prompt")).terminalSessionExportPrompt(request) : (await import("./catalog-prompts")).terminalCatalogPrompt(request) } : {}),
    onInterrupt: (callback) => {
      process.once("SIGINT", callback)
      process.once("SIGTERM", callback)
    },
  })
  if (code === 0 && checkedOutPr) {
    directory = checkedOutPr.directory
    startup = parseStartup(["--cwd", directory!])
  } else {
    client.close()
    await (await import("./exit-flushed")).exitFlushed(code)
  }
}

const [command, ...words] = positional()
if (command === "export") {
  const target = (words[0] ?? arg("session")) as SessionId | undefined
  if (!target) {
    process.stderr.write(`usage: ${PROGRAM_NAME} export <session-id> [--json] [--reasoning]\n`)
    process.exit(64)
  }
  const events: SessionEvent[] = []
  listener = { onEvent: (event) => void events.push(event) }
  const subscribed = await client.subscribe(target, 0)
  if (!subscribed.ok) {
    process.stderr.write(`error: ${subscribed.error.message}\n`)
    process.exit(1)
  }
  const lastSeq = Number(subscribed.result?.lastSeq ?? 0)
  const history = events.filter((event) => event.seq <= lastSeq)
  if (wantsJson) process.stdout.write(history.map((event) => JSON.stringify(event)).join("\n") + "\n")
  else {
    const listed = await client.send({ type: "session.list", limit: 500, archived: true })
    const summary = listed.ok ? (listed.result?.sessions as SessionSummary[] | undefined)?.find((s) => s.sessionId === target) : undefined
    process.stdout.write((await import("./export")).sessionToMarkdown(history, { ...(summary ? { title: summary.title, directory: summary.directory } : {}), reasoning: flag("reasoning") }))
  }
  client.close()
  await (await import("./exit-flushed")).exitFlushed(0)
}

// `acp`: an Agent Client Protocol agent on stdio for editors (Zed and others). Stdout carries only protocol messages.
if (startup?.kind === "acp") {
  // Loaded here: the agent draws tool cards and markdown with the terminal's own views, which nothing before the TUI needs.
  const { createAcpAgent } = await import("./acp")
  const agent = createAcpAgent({ client, listen: (handler) => void (listener = { onEvent: handler }), write: (line) => void process.stdout.write(line), version: CLI_VERSION, cwd: directory! })
  const decoder = new TextDecoder()
  let pending = ""
  for await (const chunk of Bun.stdin.stream()) {
    pending += decoder.decode(chunk, { stream: true })
    let newline = pending.indexOf("\n")
    while (newline >= 0) {
      await agent.handleLine(pending.slice(0, newline))
      pending = pending.slice(newline + 1)
      newline = pending.indexOf("\n")
    }
  }
  client.close()
  process.exit(0)
}

// `app-server`: JSON-RPC on stdio for third-party UIs (docs/embedding.md). Stdout carries only protocol messages.
if (startup?.kind === "app-server") {
  const { createAppServer } = await import("./app-server")
  const server = createAppServer({ client, listen: (handler) => void (listener = { onEvent: handler }), write: (line) => void process.stdout.write(line), version: CLI_VERSION, cwd: directory! })
  const decoder = new TextDecoder()
  let pending = ""
  const running = new Set<Promise<void>>()
  // Requests run side by side: a turn/start that waits for its turn must not block turn/interrupt or an approval reply.
  const run = (line: string) => {
    const task: Promise<void> = server.handleLine(line).finally(() => running.delete(task))
    running.add(task)
  }
  for await (const chunk of Bun.stdin.stream()) {
    pending += decoder.decode(chunk, { stream: true })
    let newline = pending.indexOf("\n")
    while (newline >= 0) {
      run(pending.slice(0, newline))
      pending = pending.slice(newline + 1)
      newline = pending.indexOf("\n")
    }
  }
  if (pending.trim()) run(pending)
  await Promise.allSettled([...running])
  client.close()
  process.exit(0)
}

let sessionId: SessionId
/** Where the terminal was started when `--session` resumed a session that lives in another directory; the TUI asks where to continue. */
let launchDirectory: string | undefined
try {
  const launched = directory!
  const remoteAccess = remoteAttach ? { readOnly: client.remoteInfo?.readOnly ?? false } : undefined
  const selected = await prepareStartup(client, startup!, directory!, runPrompt, remoteAccess).catch((error: unknown) => {
    // A terminal that restarted into a new build names the chat it had. An empty one is gone by now (a starting daemon removes
    // empty chats): that is a new chat, not an error.
    if (!relaunched || !startup?.session) throw error
    const { session: _gone, ...fresh } = startup
    return prepareStartup(client, fresh as typeof startup, directory!, runPrompt, remoteAccess)
  })
  sessionId = selected.sessionId
  directory = selected.directory
  if (startup?.kind === "tui" && startup.session && !remoteAttach) {
    const real = (target: string) => realpath(target).catch(() => path.resolve(target))
    if ((await real(launched)) !== (await real(selected.directory))) launchDirectory = launched
  }
} catch (error) {
  process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`)
  await finish(1)
}

/** The chat's opening window, asked for as soon as the session is known: the daemon reads it while this process builds the app (taken once, by the first open). */
let openingWindow = startup?.kind === "tui" ? client.loadWindow(sessionId!) : undefined
openingWindow?.catch(() => undefined)
// Its sub-agents with it: the Agents strip is in the chat's first frame, not a round trip after it (taken once, by the first `task.list`).
openingTasks = startup?.kind === "tui" && !remoteAttach ? client.send({ type: "task.list", sessionId: sessionId! }) : undefined
openingTasks?.catch(() => undefined)

/** `--ephemeral`: the session is removed once the turn is over (a turn that just ended can still report busy for a moment). */
async function deleteSession(target: SessionId) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const reply = await client.send({ type: "session.delete", sessionId: target })
    if (reply.ok || reply.error.code !== "busy") return
    await Bun.sleep(100)
  }
  process.stderr.write(`warning: ephemeral session ${target} could not be deleted\n`)
}

/** `--add-dir` entries as existing absolute directories (relative ones resolve from the project); local runs only, since the daemon checks the paths on its own machine. */
async function extraDirectories(entries: readonly string[]) {
  if (remoteAttach) throw new Error("--add-dir is local-only: the directories belong to the machine that runs the commands")
  return Promise.all(entries.map(async (entry) => {
    const resolved = path.resolve(directory ?? process.cwd(), entry.startsWith("~/") ? path.join(homedir(), entry.slice(2)) : entry)
    if (!(await stat(resolved).catch(() => undefined))?.isDirectory()) throw new Error(`--add-dir ${entry}: not a directory`)
    return realpath(resolved)
  }))
}

/** Scripted-run limits and the session's permission mode reach the daemon before anything is submitted; a daemon that cannot honour them fails the run instead of running it unrestricted. */
async function applyRunLimits(options: Startup, target: SessionId, instruction?: string, submission?: CommandInput) {
  const appendSystemPrompt = [options.appendSystemPrompt, instruction].filter(Boolean).join("\n\n")
  const limits = {
    ...(options.maxTurns ? { maxSteps: options.maxTurns } : {}),
    ...(options.tools ? { tools: options.tools } : {}),
    ...(options.excludeTools ? { excludeTools: options.excludeTools } : {}),
    ...(options.offline ? { offline: true } : {}),
    ...(options.noContextFiles ? { noContextFiles: true } : {}),
    ...(options.addDirs ? { addDirs: await extraDirectories(options.addDirs) } : {}),
    ...(options.systemPrompt !== undefined ? { systemPrompt: options.systemPrompt } : {}),
    ...(appendSystemPrompt ? { appendSystemPrompt } : {}),
  }
  if (Object.keys(limits).length) {
    const reply = await client.send({ type: "session.run.configure", sessionId: target, ...limits })
    if (!reply.ok) throw new Error(`the daemon did not accept the run limits (${reply.error.message}); restart it with --restart-daemon`)
  }
  if (options.permission) {
    // The prompt goes along: from a session's shell (which the daemon recognises, whatever this environment says), a mode
    // above that session's own is then put to the user on a card instead of refused at once. Other clients ignore it.
    const launch = submission ? (await import("@mendcode/protocol/launch")).launchOf(submission as Parameters<typeof import("@mendcode/protocol/launch").launchOf>[0]) : undefined
    const reply = await client.send({ type: "session.permission.set", sessionId: target, mode: options.permission, ...(launch ? { launch } : {}) })
    if (!reply.ok) {
      const unapproved = reply.error.code === "forbidden" && reply.error.message.includes("; not approved: ")
      if (!unapproved) throw new Error(reply.error.message)
      // The child this run just made never ran: it does not stay behind as an empty session.
      if (!options.session && !options.continue) await deleteSession(target)
      throw new Error(`${reply.error.message}\nAn operator starts it from their own terminal with:\n  ${(await import("./operator-command")).operatorCommand(process.argv.slice(2), directory!)}`)
    }
  }
  // Flags MendCode does not know belong to an extension; the daemon refuses one no extension of the project declares.
  if (options.extensionFlags) {
    const reply = await client.send({ type: "extensions.flags", sessionId: target, flags: options.extensionFlags })
    if (!reply.ok) throw new Error(reply.error.message)
  }
}

if (startup?.kind === "tui" && (startup.offline || startup.addDirs || startup.noContextFiles || startup.extensionFlags)) {
  try { await applyRunLimits(startup, sessionId!) } catch (error) {
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`)
    await finish(1)
  }
}

if (startup?.kind === "run") {
  let submission: Awaited<ReturnType<typeof prepareRunSubmission>>
  try {
    submission = await prepareRunSubmission(client, startup, sessionId!, directory!, runPrompt, remoteAttach)
    await applyRunLimits(startup, sessionId!, runOutput?.instruction, submission)
  } catch (error) {
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`)
    if (startup.ephemeral) await deleteSession(sessionId!)
    await finish(1)
  }
  if (startup.background) {
    // The daemon owns the turn; this process only hands it over and prints how to follow it.
    const handOver = () => client.send(submission)
    const accepted = await handOver()
    if (!accepted.ok) {
      process.stderr.write(`error: ${accepted.error.message}\n`)
      await finish(1)
    }
    if (startup.json) process.stdout.write(`${JSON.stringify(compat ? compatEnvelope({ kind: "result", command: "run.background", data: { sessionId: sessionId!, status: "started" } }) : { sessionId: sessionId!, status: "started" })}\n`)
    else process.stdout.write(`${sessionId!}\nrunning in the background · logs ${sessionId!} -f · attach ${sessionId!} · kill ${sessionId!}\n`)
    await finish(0)
  }
  process.stderr.write(`session: ${sessionId!}${startup.ephemeral ? " (ephemeral: deleted when the run ends)" : ""}\n`)
  // A closed pipe (e.g. `| head`) ends the run quietly, like any well-behaved CLI.
  const out = {
    write(text: string) {
      try {
        process.stdout.write(text)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EPIPE") process.exit(0)
        throw error
      }
    },
  }
  const run = (await import("./run")).createHeadlessRun({ client, sessionId: sessionId!, prompt: runPrompt, json: startup.json, ...(compat ? { compat: true } : {}), approve: startup.approve, skipPermissions: startup.skipPermissions, thinking: startup.thinking, hold: runOutput?.hold === true, ...(runOutput ? { finish: (message: string) => runOutput!.finish(message) } : {}), submit: () => client.send(submission!), out, err: process.stderr })
  listener = run
  const subscribed = await client.subscribe(sessionId!, 0)
  if (!subscribed.ok) throw new Error(subscribed.error.message)
  const code = await run.start()
  if (startup.ephemeral) await deleteSession(sessionId!)
  await finish(code)
}

// A `pr` command that checked out its branch continues here as a terminal without having loaded them.
const [{ createApp }, { createScreen }, { createResizeFrames }, { keyboardWanted }, { currentLayout }, { createCrashGuard }, { registerThemes, setTheme }, { themesFromFiles }, { PRESENTATION_MODES, registerToolDesignFiles }, { accessibleMode }] = await (terminalModules ?? loadTerminalModules())
// Theme files of the profiles, the user's and the project's `themes/` join the built-ins before settings apply.
const themeFiles = await client.send({ type: "themes.list", directory: directory! })
if (themeFiles.ok) {
  const { themes, problems } = themesFromFiles((themeFiles.result as ThemesReport | undefined)?.themes ?? [])
  registerThemes(themes)
  if (process.env.MENDCODE_THEME) setTheme(process.env.MENDCODE_THEME)
  if (problems.length) startupNotice = [startupNotice, `theme ${problems[0]!.name}: ${problems[0]!.message}${problems.length > 1 ? ` (+${problems.length - 1} more)` : ""}`].filter(Boolean).join(" · ")
  // The tool designs of the same layers (`tool-designs/<name>.json`) come in the same reply.
  const designProblems = registerToolDesignFiles((themeFiles.result as ThemesReport | undefined)?.toolDesigns)
  if (designProblems.length) startupNotice = [startupNotice, `tool design ${designProblems[0]!.name}: ${designProblems[0]!.message}${designProblems.length > 1 ? ` (+${designProblems.length - 1} more)` : ""}`].filter(Boolean).join(" · ")
  // Footer pack files come in the same answer; with none the module is not touched here (the app loads it with the footer).
  const packFiles = (themeFiles.result as ThemesReport | undefined)?.footerPacks ?? []
  if (packFiles.length) {
    const packProblems = (await import("./view/footer-pack")).registerFooterPacks(packFiles)
    if (packProblems.length) startupNotice = [startupNotice, `footer pack ${packProblems[0]!.name}: ${packProblems[0]!.message}${packProblems.length > 1 ? ` (+${packProblems.length - 1} more)` : ""}`].filter(Boolean).join(" · ")
  }
}

// The app applies the terminal-local image protocol from /customize before its first frame.
const dataDir = daemonDataDir ?? envDataDir()
// The alternate screen is the default; `--no-alt-screen`, MENDCODE_ALT_SCREEN=0 or the saved `altScreen` setting keep the chat inline.
// Screen-reader mode (`--accessible`, MENDCODE_ACCESSIBLE=1 or the saved `accessible` setting) keeps the chat inline and turns mouse reporting off, unless `--alt-screen` says otherwise.
const accessible = accessibleMode({ flag: startup?.accessible, env: process.env, saved: remoteAttach ? false : readTuiProfile(dataDir).accessible })
const altScreen = startup?.altScreen ?? (process.env.MENDCODE_ALT_SCREEN === "0" ? false : process.env.MENDCODE_ALT_SCREEN === "1" ? true : accessible ? false : (remoteAttach ? true : readTuiProfile(dataDir).altScreen))
/** stdout while the terminal is there: once it is gone (a closed window or tab) nothing more is written to it. */
let terminalGone = false
const terminalOut = {
  write: (data: string) => terminalGone || process.stdout.write(data),
  get columns() { return process.stdout.columns },
  get rows() { return process.stdout.rows },
  isTTY: process.stdout.isTTY,
}
const screen = createScreen(terminalOut, process.env,{ inline: !altScreen, keyboard: keyboardWanted(readTuiProfile(dataDir).keyProtocol, process.platform), ...(accessible ? { mouse: false } : {}), ...(relaunched !== undefined ? { keepFrame: true } : {}) })
// Whatever way the process ends, the keyboard flags it pushed come off: a shell that kept them would get escape codes for every key.
// The screen too: a process that ends by process.exit (a kill, a second ctrl+c, a fast close) leaves the alternate screen, the mouse modes and the cursor as the shell had them. Leaving twice is a no-op.
process.once("exit", () => { screen.leave(); screen.releaseKeyboard() })
// A plain `kill` ends the process without running the handler above; with the flags pushed that would leave the shell in the protocol.
// A terminal that hosts the daemon leaves the way a closed one does instead: other sessions' turns finish first (a second SIGTERM stops them).
const killed = (signal: "SIGTERM" | "SIGINT", code: number) => {
  if (!soloHost || soloHost.stopped) return process.exit(code)
  soloHost.log("warn", `[SOLO]: ${signal} while hosting the daemon; leaving after the running work`)
  exit(code)
}
if (!startup?.isolated) {
  process.once("SIGTERM", () => killed("SIGTERM", 143))
  process.once("SIGINT", () => killed("SIGINT", 130))
}
// Whatever ends this process with the daemon still in it (a kill, process.exit) is in the daemon log; a SIGKILL or a native crash leaves no line at all.
process.once("exit", (code) => {
  if (soloHost && !soloHost.stopped) soloHost.log("warn", `[SOLO]: the terminal hosting the daemon exited (code ${code}); turns still running end as interrupted`)
})
// MendCode's own pets only: another program's pets folder (Codex's) is that program's. The built-in ones (MendGirl) live in
// the executable and are listed first; their module loads with the pet list, never at start.
const pets = {
  dirs: [{ dir: "", source: "builtin" as const }, { dir: path.join(dataDir, "pets"), source: "user" as const }],
  cacheDir: path.join(dataDir, "pets-cache"),
  images: false,
}
/** The unsent prompt reaches the daemon before the socket closes; a daemon that does not answer in a second does not hold the exit. */
const draftsSaved = () => Promise.race([Promise.resolve().then(() => app?.saveDrafts()).catch(() => undefined), Bun.sleep(1000)])
/** Extension helpers end with this process; the runtime already bounds a stuck one to 2 s. */
/** Inside a herdr or tuios pane, the session's state goes to the multiplexer's sidebar (docs/herdr.md). */
const paneKit = process.env.HERDR_PANE_ID || process.env.TUIOS_PANE_ID ? await import("./herdr") : undefined
const pane = paneKit?.herdrPane(process.env)
const herdr = pane ? paneKit!.createHerdrReporter({ ...pane, program: PROGRAM_NAME, now: Date.now }) : undefined
const tuiosMetaPane = paneKit?.tuiosPane(process.env)
const tuiosMeta = tuiosMetaPane ? paneKit!.createTuiosMeta(tuiosMetaPane) : undefined
// Sub-agent rows need the pane's agent state, which the herdr report sets (tuios answers herdr's socket in its panes).
const tuiosChildren = tuiosMetaPane && herdr ? paneKit!.createTuiosChildren(tuiosMetaPane) : undefined
const paneReleased = () => Promise.race([(tuiosChildren?.clear() ?? Promise.resolve()).then(() => herdr?.release()), Bun.sleep(300)])
const extensionsStopped = () => Promise.race([Promise.resolve().then(() => app?.stopExtensions()).catch(() => undefined), Bun.sleep(2_500)])
let leaving = false
function exit(code = 0) {
  leaving = true
  screen.leave()
  // v1 prints which session this was and what it cost, so it can be resumed.
  // A crashed app may not be able to say; the exit goes on without the summary.
  let summary: string | undefined
  try { summary = app?.exitSummary({ color: process.stdout.isTTY === true && !process.env.NO_COLOR }) } catch { summary = undefined }
  if (summary) process.stdout.write(summary)
  process.stdin.setRawMode?.(false)
  void Promise.all([draftsSaved(), extensionsStopped(), paneReleased()]).then(() => finish(code), () => finish(code))
}
let hungUp = false
/**
 * The terminal is gone: SIGHUP, its input ended, or a write failed with EIO. What was being typed is saved, then the process
 * leaves as `leaveSolo` decides (a hosted daemon finishes the running work first). Terminals send SIGHUP more than once
 * (Ghostty's every 10 ms until the shell exits): the handler stays registered, and every hangup after the first is ignored.
 */
function hangUp() {
  if (hungUp) return
  hungUp = true
  if (soloHost && !soloHost.stopped) soloHost.log("info", "[SOLO]: the terminal hosting the daemon closed; leaving after the running work")
  terminalGone = true
  void Promise.all([draftsSaved(), extensionsStopped(), paneReleased()]).then(() => finish(129))
}
process.on("SIGHUP", hangUp)
// Only a terminal's input ending means it closed; piped input (tests, embedders) may end at once.
if (process.stdin.isTTY) {
  process.stdin.on("end", hangUp)
  process.stdin.on("error", hangUp)
}
// Read only for the chat the replaced terminal had: a restart that fell back to another chat opens that one at its bottom.
const reopened = handedView && startup?.kind === "tui" ? (await import("./relaunch")).readRelaunchView(handedView, sessionId!) : undefined
app = createApp({
  platform: process.platform,
  ...(herdr || tuiosMeta ? { paneState: ({ foreground, message, sessionId, facts, children }: { foreground: string; message?: string; sessionId: string; facts: PaneFacts; children: PaneChild[] }) => {
    // A sub-agent waiting on the person holds the pane as blocked too: herdr has no sub-agent rows, so that is how it shows.
    const childWaits = foreground !== "waiting_approval" ? paneKit!.waitingChild(children) : undefined
    const reported = herdr?.report({ state: childWaits ? "blocked" : paneKit!.paneState(foreground), sessionId, ...(foreground === "waiting_approval" && message ? { message } : childWaits ? { message: childWaits } : {}) })
    if (tuiosChildren) void (reported ?? Promise.resolve()).then(() => tuiosChildren.sync(sessionId, children))
    void tuiosMeta?.set(facts)
  } } : {}),
  ...(process.platform === "darwin" ? { keyboardLayout: () => currentLayout(process.env.HOME) } : {}),
  terminalConfig: { home: homedir() },
  hermesHome: process.env.MENDCODE_HERMES_HOME?.trim() || `${homedir()}/.hermes`,
  ...(startup?.tuiControl ? { tuiControl: true } : {}),
  ...(globalOptions.approve === false ? { trustPrompt: false } : {}),
  ...(traceEnabled ? { trace: (sample: import("@mendcode/protocol").TraceSample) => client.recordTrace(sample) } : {}),
  sessionId: sessionId!,
  screen,
  send: (c) => {
    if (c.type !== "task.list" || !openingTasks) return client.send(c)
    const early = openingTasks
    openingTasks = undefined
    return c.sessionId === sessionId ? early : client.send(c)
  },
  subscribe: (id, afterSeq) => client.subscribe(id, afterSeq),
  events: {
    loadWindow: (id) => {
      const early = openingWindow
      openingWindow = undefined
      return early && id === sessionId ? early : client.loadWindow(id)
    },
    loadBefore: (id, firstSeq) => client.loadBefore(id, firstSeq),
    loadAfter: (id, seq, limit) => client.loadAfter(id, seq, limit, { includeReverted: true }),
  },
  exit: () => exit(0),
  directory: directory!,
  ...(launchDirectory ? { launchDirectory } : {}),
  ...(remoteAttach ? { remote: { host: remote?.hostname ?? "unix tunnel", readOnly: client.remoteInfo?.readOnly ?? false } } : {}),
  // The same data dir the daemon uses: keybindings.json and terminal extensions live there.
  ...(remoteAttach ? {} : { dataDir }),
  ...(startup?.prompt !== undefined ? { startup: { prompt: startup.prompt } } : startup?.initialMessage !== undefined ? { startup: { initialMessage: startup.initialMessage } } : {}),
  ...(startup?.diagnostics ? { diagnostics: { memory: () => process.memoryUsage(), snapshot: async () => (await import("./diagnostics")).writeSnapshot(dataDir, "tui") } } : {}),
  version: CLI_VERSION,
  ...(process.env.MENDCODE_DEV && sameDir(process.env.MENDCODE_DEV, dataDir) ? { dev: true } : {}),
  pure,
  ...(safeMode ? { safeMode: true } : {}),
  ...(process.env.HOME ? { home: process.env.HOME } : {}),
  reducedMotion: process.env.MENDCODE_REDUCED_MOTION === "1",
  accessible,
  notice: [startupNotice, remoteAttach ? REMOTE_DISABLED_NOTE : ""].filter(Boolean).join(" · "),
  ...(relaunched !== undefined && relaunched !== "restart" ? { updated: true } : {}),
  ...(client.daemonBuildId ? { daemonBuildId: client.daemonBuildId } : {}),
  ...(remoteAttach ? {} : { daemon: { ...(daemonOlder ? { older: true } : {}), check: checkDaemonSkew, restart: restartDaemon, restartTerminal, hostsDaemon: () => Boolean(soloHost && !soloHost.stopped) } }),
  ...(reopened ? { reopened } : {}),
  ...(remoteAttach ? {} : { pets }),
  // The external editor (ctrl+x e) owns the terminal while it runs: we leave the alternate screen and raw mode, then take them back and repaint.
  terminal: {
    async suspendProcess() {
      const { shellCanResume } = await import("./job-control")
      if (!shellCanResume()) return false
      process.stdin.pause()
      screen.leave()
      process.stdin.setRawMode?.(false)
      await new Promise<void>((resolve) => {
        process.once("SIGCONT", () => {
          process.stdin.setRawMode?.(true)
          screen.enter()
          screen.invalidate()
          process.stdin.resume()
          resolve()
        })
        process.kill(process.pid, "SIGTSTP")
      })
    },
    suspend() {
      process.stdin.pause()
      screen.leave()
      process.stdin.setRawMode?.(false)
    },
    resume() {
      process.stdin.setRawMode?.(true)
      screen.enter()
      screen.invalidate()
      process.stdin.resume()
    },
  },
  ...(PRESENTATION_MODES.includes(process.env.MENDCODE_VIEW as PresentationMode) ? { mode: process.env.MENDCODE_VIEW as PresentationMode } : {}),
})
for (const event of earlyGlobals.splice(0)) app.onGlobal(event)
// Saved settings (theme, view, motion) apply before the first frame; env vars stay as overrides.
let savedSettings: Settings | undefined
const saved = await client.send({ type: "settings.get" })
if (saved.ok) {
  const settings = { ...(saved.result?.settings as Settings) }
  if (process.env.MENDCODE_THEME) { delete settings.theme; delete settings.projectThemes }
  if (process.env.MENDCODE_VIEW) delete settings.view
  app.applySettings(settings)
  savedSettings = saved.result?.settings as Settings
}
// Raw mode before the screen asks the terminal anything: a terminal still echoing prints the answer to the keyboard query (`^[[?1;2;4c`) as text.
process.stdin.setRawMode?.(true)
if (!leaving) screen.enter() // a close during start has already left: entering now would strand the alternate screen
// The terminal's background decides whether the theme paints its own (a light theme in a dark terminal); inline output keeps the terminal's.
if (!leaving && altScreen) screen.requestTerminalMode()
// An error nobody caught shows the crash screen (the draft saved, the terminal restored on leaving) instead of a stack trace over the alternate screen.
const crash = createCrashGuard({ screen, now: Date.now, version: CLI_VERSION, env: process.env, home: process.env.HOME, saveDrafts: draftsSaved, exit: (code) => (leaving ? undefined : exit(code)), resume: () => app?.render() })
// With the daemon in this process an error nobody caught can come from either side. The process survives it (a separate daemon would have died with its turn):
// the turn and the log keep going, the error is written to the daemon log, and the terminal shows the crash screen, where `r` goes back to the app.
const uncaught = (error: unknown) => {
  // A write to a terminal that closed: not a crash, a hangup.
  if ((error as NodeJS.ErrnoException | undefined)?.code === "EIO") return hangUp()
  // A promise or timer an extension left running: that extension stops and a notice names it; the app goes on.
  if (claimExtensionFault(error)) return soloHost?.log("warn", `extension fault: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  if (leaving) return soloHost?.log("error", `uncaught while leaving: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  soloHost?.log("error", `uncaught: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  void crash.handle(error)
}
process.on("uncaughtException", uncaught)
process.on("unhandledRejection", uncaught)
const resizeFrames = createResizeFrames({ draw: () => (leaving ? undefined : crash.active ? crash.redraw() : app?.render()) })
process.stdout.on("resize", () => {
  screen.resize(process.stdout.columns, process.stdout.rows)
  resizeFrames.request()
})
/** An install replaced this terminal's binary: `/restart` then switches to that build. */
let newBuildInstalled = false
/** The stamp of the binary this terminal started from (compiled local terminals only): another file there is an install not yet announced. */
let launchedStamp: string | undefined
let buildCheck: ReturnType<typeof import("./relaunch").createBuildCheck> | undefined
/** Whether the binary now installed at this terminal's path starts (`--version`, run once per install; relaunch.ts `createBuildCheck`). */
async function installedBuildStarts(): Promise<import("./relaunch").BuildCheck> {
  const { binaryStamp, createBuildCheck } = await import("./relaunch")
  buildCheck ??= createBuildCheck({ stamp: () => binaryStamp(process.execPath), run: () => warmBinary(process.execPath, dataDir) })
  return buildCheck()
}
// One decoder for the whole stream: a character whose bytes arrive in two reads (ñ, CJK, an emoji) is completed, not replaced.
const stdinText = new TextDecoder()
const stdinHold = createEscapeHold({ deliver: (text) => { if (!crash.onInput(text)) void app?.onInput(text) } })
process.stdin.on("data", (data: Buffer) => {
  soloHost?.noteInput()
  const text = stdinText.decode(data, { stream: true })
  if (!text) return
  stdinHold.feed(text)
})
await app.start()
app.render()
if (soloHost && processMode === "auto") {
  const { HAND_OFF_CHECK_MS, handOffWanted } = await import("./solo")
  const handOff = setInterval(async () => {
    if (!soloHost || soloHost.stopped || leaving) return clearInterval(handOff)
    // Alone with the daemon there is nothing to hand off: the full status (settings, loops, jobs) is read only once another client is here.
    if (soloHost.clients() <= 1) return
    const status = await client.send({ type: "daemon.status" }).catch(() => undefined)
    if (!status?.ok || !handOffWanted(status.result)) return
    clearInterval(handOff)
    soloHost.log("info", "[SOLO]: another client attached; the daemon moves to a separate process so this terminal cannot take other sessions' turns with it")
    await restartDaemon()
  }, HAND_OFF_CHECK_MS)
  handOff.unref?.()
}
// An install replaces the binary this terminal runs. The terminal says so above the prompt and keeps running as it is: it switches to
// the new build only when the user asks with `/restart`, never by itself.
if (/^(\/\$bunfs\/|[A-Za-z]:[\\/]~BUN[\\/])/.test(Bun.main) && !remoteAttach && !startup?.isolated && !startup?.ephemeral) {
  const { binaryStamp, RELAUNCH_CHECK_MS } = await import("./relaunch")
  const launched = binaryStamp(process.execPath)
  launchedStamp = launched
  let seen: string | undefined
  const timer = setInterval(() => {
    if (leaving || !app) return
    const stamp = binaryStamp(process.execPath)
    // The same new file on two checks in a row: one still being written is not announced.
    if (!stamp || stamp === launched || stamp !== seen) return void (seen = stamp)
    newBuildInstalled = true
    app.announceUpdate()
    clearInterval(timer)
    // macOS checks a new executable at a path the first time it runs there (about a second for this binary): done now, in the
    // background, `/restart` into it starts at once instead of waiting on that check. Its exit says whether the build starts.
    if (process.platform === "darwin") void installedBuildStarts()
  }, RELAUNCH_CHECK_MS)
  timer.unref?.()
}
if (savedSettings && !remoteAttach && !startup?.prompt && startup?.initialMessage === undefined) {
  // The installer's receipt names the tier the first launch starts from; it is read only while setup was never completed and no tier is saved.
  const preset = !savedSettings.onboarded && savedSettings.tier === undefined
    ? (await import("@mendcode/upgrade/install-receipt")).readInstallPreset({ ...(/^(\/\$bunfs\/|[A-Za-z]:[\\/]~BUN[\\/])/.test(Bun.main) ? { runningBinary: process.execPath } : {}), env: process.env, home: process.env.HOME, platform: process.platform })
    : undefined
  void app.openSetupIfFirstRun(savedSettings, preset)
}
