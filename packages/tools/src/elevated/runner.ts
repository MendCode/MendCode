import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { accessSync, closeSync, constants, mkdtempSync, openSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { StringDecoder } from "node:string_decoder"
import { followFile } from "../capture-output"
import { truncateHeadTail } from "../util"
import { shellWord, type ElevatedBinding } from "./binding"

/**
 * The root side of one `shell_admin` run, a POSIX shell script that never writes a path this account could have planted (a link in
 * a folder of ours would turn a root write into any file): it prints to its own output, keeps its private state in a folder root
 * makes, and only tests whether our cancel file exists. It enters the approved folder, runs a private copy when this account could
 * swap the program, checks the program's sha256 against the approval, and runs it with the fixed environment, no input and its own
 * process group. A watcher stops that group at the time limit, when the cancel file appears or when MendCode's process is gone, and
 * what the program left running in its group when it ended is stopped too; the last line names the outcome after a per-run mark. Only a
 * program that detaches itself into a session of its own (a service) outlives it, and no sudo ticket is left behind.
 */
export const ROOT_SCRIPT = `cwd=$1 ticks=$2 dir=$3 sum=$4 copy=$5 owner=$6 path=$7 home=$8 mark=$9
shift 9
exec 2>/dev/null
tmp=$(/usr/bin/mktemp -d "$home/.mendcode-admin.XXXXXX" || /usr/bin/mktemp -d /tmp/mendcode-admin.XXXXXX) || { echo "[shell_admin] cannot make a private folder"; echo "$mark setup"; exit 0; }
end() { /bin/rm -rf "$tmp"; echo; echo "$mark $1"; exit 0; }
cd "$cwd" 2>/dev/null || { echo "[shell_admin] cannot enter $cwd"; end setup; }
same() { [ -f "$1" ] || return 1; if [ -x /usr/bin/sha256sum ]; then got=$(/usr/bin/sha256sum < "$1"); else got=$(/usr/bin/shasum -a 256 < "$1"); fi; [ "\${got%% *}" = "$2" ]; }
files=$1
shift
while [ "$files" -gt 0 ]; do
  same "$1" "$2" || { echo "[shell_admin] $1 changed after it was approved; nothing ran"; end changed; }
  files=$((files-1))
  shift 2
done
run=$1
shift
if [ "$copy" = 1 ]; then
  [ -f "$run" ] && /bin/cp "$run" "$tmp/program" && /bin/chmod 700 "$tmp/program" || { echo "[shell_admin] cannot copy the program"; end setup; }
  run=$tmp/program
fi
same "$run" "$sum" || { echo "[shell_admin] the program changed after it was approved; nothing ran"; end changed; }
tree() { for child in $(pgrep -P "$1"); do echo "$child"; tree "$child"; done; }
stop() { for child in $(pgrep -P "$2"); do stop "$1" "$child"; done; kill -"$1" "$2"; }
# Its own process group: with setsid where there is one (Linux, whose sh may refuse job control without a terminal), else with job control.
alone=
for each in /usr/bin/setsid /bin/setsid; do [ -x "$each" ] && alone=$each; done
[ -n "$alone" ] || set -m
$alone /usr/bin/env -i PATH="$path" HOME="$home" LANG=C "$run" "$@" < /dev/null 2>&1 &
pid=$!
( n=0
  while /bin/sleep 0.2; do
    n=$((n+1)); why=
    if [ -e "$dir/cancel" ] || ! kill -0 "$owner" 2>/dev/null; then why=cancelled; elif [ "$n" -ge "$ticks" ]; then why=timeout; fi
    if [ -n "$why" ]; then tree "$pid" > "$tmp/tree"; echo "$why" > "$tmp/why"; kill -TERM -"$pid"; stop TERM "$pid"; /bin/sleep 2; kill -KILL -"$pid"; stop KILL "$pid"; exit 0; fi
  done ) > /dev/null 2>&1 &
watch=$!
set +m
wait "$pid"
code=$?
kill -TERM -"$watch"
stop TERM "$watch"
if kill -TERM -"$pid"; then
  n=0
  while [ "$n" -lt 10 ] && kill -0 -"$pid"; do /bin/sleep 0.2; n=$((n+1)); done
  kill -KILL -"$pid"
fi
for left in $(/bin/cat "$tmp/tree"); do kill -KILL "$left"; done
why=$(/bin/cat "$tmp/why" 2>/dev/null)
end "\${why:-$code}"`

/** How long the system's dialog may wait for the user, on top of the command's own time limit. */
export const AUTH_WAIT_MS = 120_000
/** A command printing more than this is stopped, as `shell` does. */
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024
const KEEP_HEAD = 1_000_000
const KEEP_TAIL = 3_000_000
const TICK_MS = 200

/** The argv root runs: the script above with the approval's facts. argv[0] is the resolved program. */
export function rootArgv({ binding, dir, timeoutMs, owner, mark }: { binding: ElevatedBinding; dir: string; timeoutMs: number; owner: number; mark: string }): string[] {
  return ["/bin/sh", "-c", ROOT_SCRIPT, "mendcode-admin", binding.cwd, String(Math.ceil(timeoutMs / TICK_MS)), dir, binding.sha256, binding.copy ? "1" : "0", String(owner), binding.env.PATH ?? "/usr/bin:/bin", binding.env.HOME ?? "/", mark, String(binding.files.length), ...binding.files.flatMap((file) => [file.word, file.sha256]), binding.program, ...binding.argv.slice(1)]
}

/** One launch through the system's elevation: `exited` gives its exit code and what it printed about the dialog itself. */
export type ElevationRun = { exited: Promise<{ code: number; stderr: string }>; stop(): void }
/** How root is reached here. `dialog` names what the user signs in with; tests use a launcher that runs the root argv unelevated. */
export type ElevationLauncher = { dialog: string; launch(input: { argv: string[]; prompt: string; stdout: number }): ElevationRun }
export type ElevationMethod = { kind: "macos" } | { kind: "pkexec"; program: string } | { kind: "askpass"; sudo: string; askpass: string }

/** A file root owns that this account cannot change, nor swap through a folder above it. */
function rootOwned(file: string): boolean {
  try {
    if (statSync(file).uid !== 0) return false
    for (let at = file; ; at = path.dirname(at)) {
      try { accessSync(at, constants.W_OK); return false } catch { /* not writable: good */ }
      if (path.dirname(at) === at) return true
    }
  } catch { return false }
}

/**
 * How this machine asks the user to sign in as administrator, or why it cannot here. macOS: osascript's `with administrator
 * privileges`, the system's own authorization dialog (the password goes to the OS, never to osascript or MendCode). Linux with a
 * local graphical session: pkexec and its polkit dialog, else `sudo -A` with a root-owned graphical askpass. A remote shell
 * (SSH) or no display: refused, since the dialog would show on a screen nobody watching this session sees, or nowhere.
 */
export function elevationMethod({ platform = process.platform, environment = process.env, usable = rootOwned }: { platform?: NodeJS.Platform; environment?: Readonly<NodeJS.ProcessEnv>; usable?: (file: string) => boolean } = {}): ElevationMethod | { refusal: string } {
  if (platform !== "linux" && platform !== "darwin") return { refusal: `running a command as administrator is not supported on ${platform}` }
  const headless = `there is no local desktop to show the admin dialog on (${environment.SSH_CONNECTION || environment.SSH_TTY ? "this is a remote SSH session" : "no DISPLAY or WAYLAND_DISPLAY"}). Tell the user the exact command and why, so they can run it in their own terminal on that machine, or allow that one command without a password in sudoers (NOPASSWD), after which sudo -n runs it in the shell`
  if (environment.SSH_CONNECTION || environment.SSH_TTY) return { refusal: headless }
  if (platform === "darwin") return usable("/usr/bin/osascript") ? { kind: "macos" } : { refusal: "this Mac has no /usr/bin/osascript to show the admin dialog" }
  if (!(environment.DISPLAY || environment.WAYLAND_DISPLAY)) return { refusal: headless }
  for (const program of ["/usr/bin/pkexec", "/bin/pkexec"]) if (usable(program)) return { kind: "pkexec", program }
  const askpass = environment.SUDO_ASKPASS
  if (askpass && usable(askpass)) for (const sudo of ["/usr/bin/sudo", "/bin/sudo"]) if (usable(sudo)) return { kind: "askpass", sudo, askpass }
  return { refusal: "neither pkexec (polkit) nor a root-owned SUDO_ASKPASS program is installed to show the admin dialog. Tell the user to install their desktop's polkit agent and pkexec, or run the command themselves" }
}

/** The argv that shows the system's dialog and then runs `root` as root. `sudo -k` with a command neither uses nor leaves a ticket. */
export function methodArgv(method: ElevationMethod, root: readonly string[], prompt: string): string[] {
  if (method.kind === "macos") return ["/usr/bin/osascript", "-e", "on run argv", "-e", "do shell script (item 1 of argv) with prompt (item 2 of argv) with administrator privileges without altering line endings", "-e", "end run", root.map(shellWord).join(" "), prompt]
  if (method.kind === "pkexec") return [method.program, ...root]
  return [method.sudo, "-A", "-k", "--", ...root]
}

export function dialogName(method: ElevationMethod): string {
  return method.kind === "macos" ? "macOS's own administrator dialog" : method.kind === "pkexec" ? "the system's polkit dialog (it names /bin/sh, which runs the command above)" : `the askpass dialog (${method.askpass})`
}

/** The launcher that reaches root for real. A stopped launch is ended best effort: root's side stops itself on the cancel file. */
export function systemLauncher(method: ElevationMethod): ElevationLauncher {
  return {
    dialog: dialogName(method),
    launch({ argv, prompt, stdout }) {
      const command = methodArgv(method, argv, prompt)
      const env: NodeJS.ProcessEnv = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "C", ...(process.env.HOME ? { HOME: process.env.HOME } : {}), ...(method.kind === "askpass" ? { SUDO_ASKPASS: method.askpass } : {}), ...(method.kind !== "macos" ? pick(["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]) : {}) }
      // macOS: osascript prints the command's output when it ends, and the dialog's errors on its own stderr. Linux: root writes straight to our file.
      const child = spawn(command[0]!, command.slice(1), { stdio: ["ignore", stdout, method.kind === "macos" ? "pipe" : stdout], env })
      let stderr = ""
      child.stderr?.setEncoding("utf8").on("data", (text: string) => { if (stderr.length < 4000) stderr += text })
      const exited = new Promise<{ code: number; stderr: string }>((resolve) => {
        child.once("error", (error) => resolve({ code: -1, stderr: error.message }))
        child.once("exit", (code, signal) => resolve({ code: code ?? (signal ? 128 : -1), stderr }))
      })
      return { exited, stop: () => { try { child.kill("SIGTERM") } catch { /* gone, or root's now */ } } }
    },
  }
}

const pick = (names: readonly string[]) => Object.fromEntries(names.flatMap((name) => process.env[name] ? [[name, process.env[name]!]] : []))

export type ElevatedOutcome = { output: string; truncated: boolean; isError: boolean; status: "exit" | "timeout" | "cancelled" | "changed" | "denied" | "failed"; exitCode?: number; durationMs: number }

/** What a launch that never reached root means, from the dialog's own exit and message. */
function launchFailure(method: string, code: number, stderr: string): string {
  if (/-128\b|User canceled/i.test(stderr)) return "the admin dialog was cancelled; nothing ran"
  if (/-60005|-60007|-60008|not authori[sz]ed|incorrect password|Authentication failed/i.test(stderr)) return "authentication failed or was refused; nothing ran"
  if (method.includes("polkit") && code === 126) return "the polkit dialog was dismissed; nothing ran"
  if (method.includes("polkit") && code === 127) return "polkit refused, or no authentication agent is running in this desktop session; nothing ran"
  return `the admin dialog did not run the command (exit ${code}${stderr.trim() ? `: ${stderr.trim().slice(0, 300)}` : ""}); nothing ran`
}

/**
 * Runs an approved binding through `launcher` and returns its output the way `shell` does: head and tail of what it printed, then
 * `[exit N]`, `[timed out …]` or `[cancelled]`. The user's password goes only to the system's dialog; MendCode passes none.
 */
export async function runElevated({ binding, launcher, timeoutMs, signal, onOutput, owner = process.pid, authWaitMs = AUTH_WAIT_MS, prompt }: { binding: ElevatedBinding; launcher: ElevationLauncher; timeoutMs: number; signal: AbortSignal; onOutput?: ((chunk: string) => void) | undefined; owner?: number; authWaitMs?: number; prompt: string }): Promise<ElevatedOutcome> {
  const started = Date.now()
  const dir = mkdtempSync(path.join(tmpdir(), "mendcode-admin-"))
  const mark = `__mendcode_admin_${randomBytes(12).toString("hex")}__`
  let fd: number | undefined
  try {
    fd = openSync(path.join(dir, "out"), "a+", 0o600)
    const follower = followFile({ fd })
    const decoder = new StringDecoder("utf8")
    let head = "", tail = "", dropped = 0, bytes = 0
    const keep = (text: string) => {
      if (head.length < KEEP_HEAD) { const room = KEEP_HEAD - head.length; head += text.slice(0, room); text = text.slice(room) }
      if (!text) return
      tail += text
      if (tail.length > KEEP_TAIL) { dropped += tail.length - KEEP_TAIL; tail = tail.slice(-KEEP_TAIL) }
    }
    const drain = (live: boolean) => {
      for (let chunk = follower.next(); chunk; chunk = follower.next()) {
        bytes += chunk.length
        const text = decoder.write(chunk)
        keep(text)
        if (live && !text.includes(mark)) onOutput?.(text)
      }
    }
    let stopping: "timeout" | "cancelled" | "size" | undefined
    const run = launcher.launch({ argv: rootArgv({ binding, dir, timeoutMs, owner, mark }), prompt, stdout: fd })
    let killer: ReturnType<typeof setTimeout> | undefined
    const stop = (why: "timeout" | "cancelled" | "size") => {
      if (stopping) return
      stopping = why
      try { writeFileSync(path.join(dir, "cancel"), "") } catch { /* the folder is ours; best effort */ }
      // Root's watcher ends the command within a fraction of a second; the launcher (a dialog still open) goes after it.
      killer = setTimeout(() => run.stop(), 3_000)
    }
    const onAbort = () => stop("cancelled")
    signal.addEventListener("abort", onAbort, { once: true })
    if (signal.aborted) onAbort()
    const deadline = setTimeout(() => stop("timeout"), timeoutMs + authWaitMs)
    const poll = setInterval(() => { drain(true); if (bytes > MAX_OUTPUT_BYTES) stop("size") }, 50)
    const launched = await run.exited
    clearInterval(poll)
    clearTimeout(deadline)
    if (killer) clearTimeout(killer)
    signal.removeEventListener("abort", onAbort)
    drain(false)
    keep(decoder.end())
    const full = dropped > 0 ? `${head}\n… output omitted …\n${tail}` : head + tail
    const at = full.lastIndexOf(`\n${mark} `)
    const durationMs = Date.now() - started
    if (at < 0) {
      const shown = truncateHeadTail({ text: full.trim() })
      const reason = stopping === "timeout" ? `no one answered the admin dialog within ${Math.round(authWaitMs / 1000)} s; nothing ran` : stopping === "cancelled" ? "cancelled before the command started" : launchFailure(launcher.dialog, launched.code, launched.stderr)
      return { output: `${shown.text ? `${shown.text}\n` : ""}[${reason}]`, truncated: shown.truncated, isError: true, status: stopping === "cancelled" ? "cancelled" : "denied", durationMs }
    }
    const outcome = full.slice(at + mark.length + 2).trim()
    // The script prints one empty line before its mark.
    const body = full.slice(0, at).replace(/\n$/, "")
    const shown = truncateHeadTail({ text: body })
    const line = (text: string) => `${shown.text}${shown.text && !shown.text.endsWith("\n") ? "\n" : ""}[${text}]`
    if (outcome === "timeout") return { output: line(`timed out after ${timeoutMs} ms`), truncated: shown.truncated, isError: true, status: "timeout", durationMs }
    if (outcome === "cancelled") return { output: line(stopping === "size" ? `stopped: more than ${MAX_OUTPUT_BYTES / 1024 ** 2} MB of output` : "cancelled"), truncated: shown.truncated, isError: true, status: "cancelled", durationMs }
    if (outcome === "changed") return { output: shown.text, truncated: false, isError: true, status: "changed", durationMs }
    if (outcome === "setup") return { output: shown.text, truncated: false, isError: true, status: "failed", durationMs }
    const exitCode = Number(outcome)
    if (!Number.isInteger(exitCode)) return { output: line(`unknown outcome ${outcome.slice(0, 40)}`), truncated: shown.truncated, isError: true, status: "failed", durationMs }
    return { output: exitCode === 0 ? shown.text : line(`exit ${exitCode}`), truncated: shown.truncated, isError: exitCode !== 0, status: "exit", exitCode, durationMs }
  } finally {
    if (fd !== undefined) try { closeSync(fd) } catch { /* closed */ }
    rmSync(dir, { recursive: true, force: true })
  }
}
