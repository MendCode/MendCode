Use `mendcode upgrade` to replace the installed binary with a release from GitHub Releases. It uses `MendCode/MendCode` unless `MENDCODE_UPGRADE_REPO` says otherwise.

## Upgrading MendCode

Run the command with the target or options you need:

`mendcode upgrade` never starts, stops or signals a process, and never touches MendCode v1's data (`~/.mendcode-v1`, `~/.local/share/mendcode`). It writes only the installed program (and its `.prev`, `.new` and receipt beside it) and its own `upgrade.json` and `upgrade-recovery.json` in the data directory.

The program name in help is the one you typed: `mendcode`, or the name of a renamed copy such as `mendcode-beta`.

```
mendcode upgrade [target] [--channel stable|beta|dev|nightly] [--method direct|curl] [--inspect|--set] [--check] [--force] [--require-signature] [--rollback] [--json] [--dir D]
```

| Flag | Effect |
|---|---|
| (none) | install the newest release of the remembered channel (`stable` until you pick another) |
| `--channel C` | choose the channel; it is remembered in `<data dir>/upgrade.json` |
| `target` | an exact version/tag, or `latest`; exact targets resolve by tag, including older releases outside the latest 100 |
| `--require-signature` | refuse to install without a verified cosign signature; without it, a missing `cosign` means the SHA256 check alone, and the result says so (a signature that fails is always refused; an install only) |
| `--allow-unsigned` | accepted for older scripts; the SHA256 check alone without `cosign` is now the default |
| `--method M`, `-m M` | `direct` or `curl` uses the verified binary installer, even over a copy a package manager installed; npm/pnpm/bun/brew/choco/scoop fail before networking, because those managers update their own copy |
| `--inspect` | read local channel/version/recovery metadata and verify rollback availability, without network or writes |
| `--set --channel C` | persist the channel without checking or installing |
| `--check` | only report; nothing is downloaded or written (the channel is not remembered either) |
| `--force` | install even when already up to date, or when the release is older than the running version |
| `--rollback` | go back to the previous binary; running it again returns to the newer one |
| `--json`, `--format json` | one line `{"schema":"mendcode.cli","kind":"result"\|"error","command":"upgrade",...}` |
| `--dir D` | data directory, like the rest of the CLI (`--dir`, else `MENDCODE_DIR`, else `~/.mendcode`) |

Choose only one of `--check`, `--inspect`, `--set` and `--rollback`. For example, `mendcode upgrade --check --channel beta` previews beta without saving it. `mendcode upgrade channel set beta` saves it without installing.

| Exit code | Meaning |
|---|---|
| 0 | OK |
| 1 | Failure |
| 64 | Usage error |

### Downgrade deliberately

An exact older target requires `--force`; naming its version alone is not consent to downgrade. The refusal identifies the running and requested versions.

The POSIX installer likewise checks the installed binary's version, warns with both versions, and requires `--force`. The PowerShell installer uses `-Force`.

Stable, beta and nightly versions are ordered numerically. Development hashes are not ordered versions.

## Channels

When a full GitHub release page has no matching channel or requested nightly build, the updater checks up to five pages in total. An exact non-nightly tag still uses the tag endpoint.

| Channel | Tags | GitHub flag | Newest is decided by |
|---|---|---|---|
| `stable` | `vX.Y.Z` | release | semver |
| `beta` | `vX.Y.Z-beta.N`, and `vX.Y.Z` | prerelease | semver (`beta.10` is newer than `beta.9`) |
| `dev` | `dev-<shortsha>` | prerelease | publication time |
| `nightly` | `vX.Y.Z-nightly.YYYYMMDD.RUN`, and the beta and stable tags | prerelease | version, date, then numeric run |

### Choose a channel

| Command or option | Result |
|---|---|
| `mendcode upgrade --channel beta` | Installs the newest beta or a newer stable |
| `--channel nightly` | Installs the newest nightly or a newer beta or stable |
| `upgrade --channel stable` | Goes back to releases only |
| `--check` | Only reports |

Channel selection uses `MendCode/MendCode` with no environment variable and remembers the channel. The one `nightly` release holds the latest build, named by its tag `vX.Y.Z-nightly.YYYYMMDD.RUN`.

The first releases are `v0.0.1-beta.N`, then `v0.0.1`. Nightly tags (`vX.Y.Z-nightly.YYYYMMDD.RUN`) are published by `nightly.yml` each day `main` changed; see [releases](release.md#channels).

The same tag shapes are accepted by `install.sh` / `install.ps1`; see [release.md](release.md#channels).

### Which releases qualify

A tag whose shape and prerelease flag disagree, such as `v1.2.3` marked prerelease, is ignored. Drafts and other tags are ignored too.

| Channel | Takes |
|---|---|
| `stable` | Stable releases only, never a prerelease |
| `beta` | Its own releases and `stable` |
| `nightly` | Its own releases, `beta` and `stable` |
| `dev` | Only dev builds |

A newer stable reaches a beta or nightly user. A channel with no release of its own yet, such as a new repository's beta, installs the stable one instead of failing.

At the same `X.Y.Z`, betas come before nightlies, and both before the stable release of that version.

### Compare with the running version

The running version is compared with the newest release of the channel:

| Release compared with running version | Result |
|---|---|
| Newer | An update |
| Same | "up to date" |
| Older | "ahead"; not installed unless `--force` or an exact older target is given |
| Cannot be compared, such as the checkout's `0.0.1-dev` | Offered the update |

A dev build is identified by its `dev-<sha>` tag, with no ordering.

## Where the binary goes

Releases contain direct binaries `mendcode-<version>-<os>-<arch>` plus `SHA256SUMS`. No archives are required.

| Asset component | Value |
|---|---|
| OS | `darwin|linux|windows`, from `process.platform` |
| Architecture | `arm64|x64`, from `process.arch` (Windows: `x64` only) |
| Version | Release tag without its leading `v`; a dev tag stays unchanged |

### Installed by a package manager

A copy that npm, Homebrew, Scoop, winget, Nix or the system's package manager installed is updated by that manager, so its records
keep describing the file that is there. `mendcode upgrade` recognises where those managers put the program and stops before any
download with the command to run instead (`brew upgrade mendcode`, `npm install -g mendcode@latest`, `scoop update mendcode`,
`winget upgrade MendCode.MendCode`). `--check` still reports a newer release and names the same command. `--method direct` replaces
the copy in place anyway.

For npm, `mendcode upgrade --check` suggests `npm install -g mendcode@beta` on the beta channel, not `@latest`. npm has no nightly builds. To switch to nightly, remove the npm copy and use the [installer](release.md#channels) with `--channel nightly`.

### Windows

The asset is `mendcode-<version>-windows-x64.exe`, checked against the same `SHA256SUMS`, release index and signatures as the others. It does not go to `<data dir>/bin`: the running `mendcode.exe` is replaced where it lives, or, when `upgrade` runs from source, at the `install.ps1` location (`MENDCODE_INSTALL_DIR`, else `%LOCALAPPDATA%\Programs\mendcode\mendcode.exe`).

A running program cannot be overwritten or deleted on Windows, but it can be renamed. The new file is written beside it as `mendcode.exe.new` and its SHA256 is read back from disk; then `mendcode.exe` is renamed to `mendcode.exe.old` and the new file takes its name. If that last step fails, `mendcode.exe.old` is renamed back, so `mendcode.exe` is always a whole program. The next start of MendCode removes `mendcode.exe.old`; while a daemon of the old version still runs from it, it stays, and a later `upgrade` asks you to restart the daemon (`mendcode daemon restart`) first. The installer's receipt (`.mendcode-install`) gets the new digest and keeps its tier.

`--rollback` is not available on Windows: install the version you want with `mendcode upgrade <version> --force`. An architecture other than x64, or no known install location, ends with the `install.ps1` command.

The initial install scripts use the same asset names and checksum contract. Their installed command is `mendcode`, while upgrade retains the paths below.

The managed binary keeps the file name it has always had inside the data directory. Renaming on-disk names is a separate, planned migration.

```
<install dir>/mendcode         the program that runs (the folder the installer used, `~/.local/bin` by default; mode 755)
<install dir>/mendcode.prev    the program it replaced (for --rollback)
<install dir>/mendcode.new     staging only, removed on failure
<data dir>/upgrade.json        {"channel","lastCheckAt","lastVersion"}
<data dir>/upgrade-recovery.json  the identity of the current and the retained program
```

A compiled `mendcode` replaces itself where it lives, so the command on `PATH` is the one that is updated (symbolic links are followed, never replaced). Only a run from source, which has no program of its own, keeps its copy in `<data dir>/bin/` (`mendcode`, `.prev`, `.new`) with no `PATH` entry.

Installation proceeds in order:

1. Stage the new binary as `.new`.
2. Start it with `--version`: a program that does not run on this machine is refused and everything stays as it was.
3. Copy the current one to `.prev`.
4. Rename `.new` over `mendcode`, then give the installer's receipt (`.mendcode-install`) the new digest. Its tier line stays.

The rename is atomic, so the command always exists with complete content. A data directory inside a legacy MendCode location is refused. When the install folder cannot be written (a system folder installed with administrator rights), the error names it: reinstall with the installer, or update as the user who owns it.

Downloads retry a dropped connection, a timeout or a busy server (three tries, one second apart, then two). A refusal (404, an invalid token) ends at once; GitHub's request limit says when it opens and that `gh auth login` or `GH_TOKEN` raises it. `scripts/install-dev.sh`, a wrapper around a checkout, is unrelated and untouched.

### Switch an open terminal to the new build

On macOS and Linux, an open terminal checks its own binary every 20 seconds. When the file was replaced, it immediately shows `✓ New build installed · /restart to switch`.

The notice sits on the right of the prompt's top rule. It takes no row, so nothing above the prompt moves; a prompt without that rule shows it right-aligned on a row of its own.

The terminal never restarts by itself: it keeps running as it is until you type `/restart`, which reopens it in place on the same chat with the new build. A terminal that hosts the daemon itself asks you to wait while other work runs.

`/restart` does not wait for the chat's answer: the answer runs in the daemon and keeps streaming in the new build. Only a terminal that hosts the daemon waits for it, since that answer ends with the process. The chat reopens scrolled to the row you were reading. The new build is run once with `--version` before anything closes; a build that does not start is refused with a notice and the terminal keeps running as it is.

After `/restart` into the new build, `✓ Updated to the new build` takes the same place until the first key.

It is the same process, with the same pid and terminal tab, not a second one. A chat with no messages comes back as a new empty chat.

On Windows, or when started with `--isolated`, `--ephemeral` or attached to a remote daemon, restart `mendcode` yourself.

### Replace the background daemon

The background daemon is replaced on the next launch once it is idle, using the existing version-skew check.

`mendcode --restart-daemon` does it immediately:

1. Stop the daemon of the data directory, but only if the process in `mendd.lock` is a MendCode daemon for that directory. Otherwise it says what it found and signals nothing.
2. Start a new daemon.
3. Exit without opening the terminal.

## Version skew

A daemon keeps running after the client is updated or its source edited. Client and daemon compare build ids in the handshake, on launch and after every reconnect.

A release build carries its own id. A development run hashes the sources the daemon runs: `packages/*/src`, prompts, built-ins, `apps/cli/package.json`.

A terminal-only edit therefore does not make a daemon look old. `scripts/build.ts` also hashes `apps/cli/src` for release binaries.

### When builds differ

- Older and idle (no turns, background jobs, running loops or other attached client): it is restarted without a notice (there is nothing to do about it; `/daemon` shows the build that runs). This happens once per run; a second mismatch means the terminal is the older side.
- Older and in use: nothing is stopped and nothing is said; it keeps working and is replaced the next time a terminal finds it idle. `/daemon` says `(older than this terminal)`.
- `/daemon` shows the build and work. `/daemon restart` schedules a restart when running work ends. In the shell, `mendcode daemon restart` refuses a busy daemon unless you pass `--force`.

`mendcode daemon restart --force` waits up to 120 seconds for commands, background tasks and agents before stopping them. Set `--grace SECONDS` from 0 to 3,600 to change this wait. It does not wait for approval answers. An interrupted turn can get a follow-up turn after the restart, unless `resumeAfterRestart` is off or it is over a limit; your own `!` commands are never run again. See [resuming after a restart](automation.md#resume-after-a-daemon-restart).

### Restart this terminal

`/restart` restarts this terminal from the installed build on the same chat. Drafts are kept; extensions are stopped first.

The daemon and the other terminals keep running. A daemon older than the new build is then replaced by the check above once it is idle.

If the daemon runs separately, `/restart` switches immediately and the answer keeps streaming. Only a terminal hosting the daemon waits for the current turn. It shows `/restart waits for the current response · esc cancels` above the prompt.

Esc drops the wait and leaves the response running. A terminal that hosts the daemon itself restarts only when no other work runs, and says so otherwise.

Where a process cannot replace itself, as on Windows, it says to reopen.

### Reload resources without restarting

`/reload` reads this session's resources again with no restart:

| Component | Reloads |
|---|---|
| Daemon | The project's extensions and their MCP servers |
| This terminal | Keybindings, extensions, enabled packages' activation and theme files |

In a Claude session `/reload` also ends the idle Claude Code process, which reads its plugins, hooks and settings only at start: the next message starts a new one on the same conversation. A running turn or background task is never cut; the process ends after it.

Skills, custom commands and context files are read again at each turn already.

`/reload` waits for a running response even with a separate daemon. Neither `/reload` nor `/restart` waits for an unreachable hub chat. Other terminals pick up the reloaded extensions without restarting.

### Restart or diagnose the daemon
- `/daemon restart` on a busy daemon restarts it once its running work ends (`daemon.shutdown` with `whenIdle`, `restartPending` in its status); every terminal's reconnect starts the installed build, and until then the terminal shows `daemon restarts on the new build when its running work ends`.
- A command the daemon cannot parse, which the client built itself, shows `daemon rejected <command> · it may be an older build · /daemon restart`; the schema detail goes to the debug log (`--log-level DEBUG`).

## Verification

The downloaded binary's sha256 must equal its unique line in the release's `SHA256SUMS` before anything is written. Downloads must be https and are size-limited.

The install is refused with an error and the installed binary is left alone if any of these occur:

- Missing `SHA256SUMS`.
- Missing entry for the version/platform.
- Duplicate entries.
- A mismatch.

### Release identity and proofs

Installation also requires a `release-index.json`. It binds repository, release tag, channel, binary digest/size and storage compatibility.

One of two proofs is required, chosen by what the release carries:

- **cosign signature** (every release `release.yml` makes carries the bundles; they verify offline and need no GitHub account): the updater verifies `SHA256SUMS` against `SHA256SUMS.sigstore.json` and the binary against `<asset>.sigstore.json` with `cosign verify-blob`, pinned to `https://github.com/<repo>/.github/workflows/release.yml@refs/tags/<tag>` and the GitHub Actions OIDC issuer. The release index must then match its digest in the signed `SHA256SUMS`. A missing bundle blocks the install.
- **GitHub provenance** (only a release with `provenance.sigstore.json` and no cosign bundles): the updater verifies both index and binary with `gh attestation verify`, pinned to the repository, release workflow and source tag, refusing self-hosted runners. It needs a signed-in `gh`, which is why the cosign bundles come first.

On Darwin, installation also requires `codesign --verify --strict`. A missing index or bundle and an invalid signature block activation.

Verification uses isolated temporary files: a temporary `GH_CONFIG_DIR`, `TUF_ROOT` and cache. No verifier output or token is returned to the CLI.

### When cosign is missing

When `cosign` is not installed, `mendcode upgrade` installs after the SHA256 check alone. It prints `WARNING: verified by SHA256 only` with how to get the signature checked, and records `"verification":"checksum-only"` in the `--json` result.

`--require-signature` refuses instead. Nothing else relaxes verification: a signature that fails, a missing bundle and a digest mismatch are always refused.

The automatic updater (`autoupdate`) always requires the signature. It installs nothing on a machine without `cosign`.

## Private repository

A private repository, such as a fork or a mirror of one, answers anonymous requests with 404. A token that can read the repository's contents is enough.

The updater reads a token in this order:

1. `GH_TOKEN`.
2. `GITHUB_TOKEN`.
3. `gh auth token`, using the GitHub CLI after `gh auth login`.

The token is sent only to `api.github.com`. Assets are downloaded through their API endpoint; its redirect to signed storage is followed without the token.

Without a token, an API 404/401/403 says to sign in with `gh auth login` or set `GH_TOKEN`. Public repositories and mirrors need no token.

The installers use `gh` for the same purpose; see [release.md](release.md#installing-from-a-private-fork-or-repository).

### Rollback and recovery

`upgrade-recovery.json` records the attested identity of the current and retained binary. Rollback is offline and checks both executable hashes and equal storage source fingerprints before swapping them.

Legacy/unrecorded binaries, modified retained bytes or different schema fingerprints require external recovery. No database or user data is restored.

The updater serializes activation, rollback and channel changes with `<data dir>/upgrade.lock`. After a crash, inspect its recorded PID before recovering the lock.

## Configuration

| Setting | Where |
|---|---|
| `MENDCODE_UPGRADE_REPO=owner/name` | environment; wins over the constant |
| `UPGRADE_REPO` | `packages/upgrade/src/settings.ts`; `MendCode/MendCode` |
| `GH_TOKEN`, `GITHUB_TOKEN`, `gh auth token` | credentials for a private repository, read in that order |

The environment variable is for a mirror, a fork or a test repository. Legacy `OWNER/mendcode` values are refused, and a malformed `owner/name` cannot steer the request to another URL.

## Release pipeline

`.github/workflows/release.yml` handles pushed `v*` / `dev-*` tags and manual dispatch from an existing tag. It runs these steps:

1. Check once.
2. Build five versioned binaries on native runners.
3. Smoke each artifact.
4. Generate a CycloneDX SBOM.
5. Sign payloads and `SHA256SUMS` with cosign keyless.
6. Create the release, marked prerelease for beta, nightly and dev.

GitHub provenance is enabled for public repositories and explicitly skipped for private ones. Private releases are verified through the cosign bundles.

See [release.md](release.md) for the release procedure, permissions, verification and OS trust limits.

Each binary includes the CLI, daemon and packaged resources; no checkout or separate Bun install is required to start
the daemon. See [automation.md](automation.md#standalone-binary) for build flags and the opt-in compiled smoke.

## Not done yet

- The first public release is the real canary of the public path: anonymous downloads, GitHub provenance and the installers' `curl | sh` form. The private betas ran the workflow end to end, but the updater and the installers were tested against fakes for every public case.
- The POSIX installer prints the line that puts its folder on `PATH` but does not edit a shell file. The PowerShell installer supports Windows (it could not be parsed or run where this was written, `pwsh` being unavailable); upgrade on Windows is exercised by the `windows-smoke` workflow (a Windows runner, on demand and for pull requests), not by the release gate.
- GitHub/Darwin verification awaits published assets.
- Only the newest 100 releases of the repository are read.

`mendcode update` aliases `upgrade`. v1-style `upgrade channel` and `upgrade channel set C` inspect/set the preference locally. An exact target and `--channel` are mutually exclusive; a target does not change the saved channel.

## Terminal and automatic checks

Open `/release-channel` to inspect the saved channel locally. Key hints stay in the header.

| Key | Does |
|---|---|
| Arrow keys | Select |
| Enter | Save without installing |
| `c` | Check for updates |
| `a` | Cycle automatic policy |
| Escape | Return to chat |
| `PgUp/PgDn` | Scroll the compact layout |

| Direct form | Does |
|---|---|
| `/release-channel nightly` | Select the nightly channel |
| `/release-channel check` | Check for updates |
| `/release-channel autoupdate off|notify|on` | Choose automatic policy |

Read-only remote peers can inspect only. Checks, channel changes and policy changes require a full-access token. No listener or authentication policy is added.

### Automatic update policy

| `settings.autoupdate` | Behavior |
|---|---|
| Unset or `false` | **Off** |
| `"notify"` | `notify` pushes an update notification without installation |
| `true` | May silently install a newer stable patch in the same major/minor, only while the daemon is idle |

Opting in performs one daemon-start check, and changing the setting wakes a check. Beta/nightly/dev, major/minor changes and prerelease running versions only notify.

Verification failures preserve the installed binary. Policy and activity are rechecked before activation. Restart is explicit, never forced.

Checks share an in-flight request; there is no polling timer. New terminals receive the daemon's last update notice during their handshake.

### Protocol

The protocol uses `release.inspect`, `release.set` and `release.check`. Pushed `release.available` reports availability or a completed installation.

The zod-free client entry provides the channel constants and report types; views load lazily.
