# Performance budgets

Use the isolated benchmarks to measure terminal and daemon startup, memory and frame time, then check them against stored budgets. Compare builds with physical footprint and CPU, not RSS alone.

## Run a benchmark

The published numbers, with their machine, method and the command for each, are in [benchmarks](benchmarks.md); they are
dated runs, not the historical baseline below. On 2026-10-04 the restricted host refused `ps` with `EPERM`,
so `bun scripts/perf.ts --check` could not collect RAM or frame results. A separate call to
the exported `compiledTarget` and `measureCliStartup` measured compiled help startup (five
launches, temporary HOME/data); it does not establish the remaining performance budgets.

Reproduce the isolated help measurement without process inspection:

```sh
bun -e '
import { compiledTarget, measureCliStartup } from "./scripts/perf"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
const dir = mkdtempSync(path.join(tmpdir(), "mend-readme-startup-"))
try { console.log(await measureCliStartup(await compiledTarget(dir))) }
finally { rmSync(dir, { recursive: true, force: true }) }
'
```

`bun scripts/perf.ts` is the repeatable benchmark of the terminal client and the daemon. It builds the compiled binary (the flags of `bun run build`), seeds a session of N messages through the real store, starts the real daemon on the offline faux engine with a throwaway `HOME`, and runs the terminal client against it in a fresh process. Nothing touches `~/.mendcode*`, the network or a provider.

```
bun scripts/perf.ts [--messages 0,1000,10000] [--scroll-presses 120] [--mode daemon,solo] [--exec-argv FLAGS] [--source] [--check]
```

JSON goes to stdout, a table to stderr. `--check` exits 1 when a budget is exceeded.

`--scroll-presses` pages up that many times (1,500 reaches the top of 10,000 messages); `--exec-argv` bakes Bun runtime flags into the compiled binaries to measure them.

`--source` measures the same code under `bun` instead of the compiled binary; it loads every zod locale (the daemon reads about 165 MB instead of 120), so use it only to compare source changes quickly.

## What is measured

| Measure | How |
|---|---|
| Daemon RSS | `ps` on the daemon process: idle (no client) and with the client attached and reading |
| Client RSS | the client process after start-up (idle), after paging through the whole history, and after streaming an answer; JS heap is reported beside it |
| Messages | 0, 1,000 and 10,000 (user and agent alternating, markdown with lists and code) |
| Start-up | app module graph import, first drawn frame, `help` end to end (median of 5), daemon printing its socket |
| Frame time | p50, p95, max of one frame: idle redraw, page up and page down through the history, one streamed delta (400 deltas, about 18 KB). The real differential screen encodes each frame into a byte counter |

The probe (`scripts/perf-client.ts`) wires the client like `apps/cli/src/main.ts`: real `@mendcode/client`, `createApp` and `createScreen`. Frames are drawn on demand, one per event, which is the worst case; the real renderer coalesces events inside 16 ms.

Memory is reported twice. RSS (`ps`) counts the binary's clean code pages and pages the kernel can drop or compress, so it moves between identical runs (the real CLI's client RSS 60 s after a reply ranged from 55 to 85 MB while its footprint stayed within 29 to 33 MB). On macOS `scripts/perf-proc.ts` also reads the physical footprint, its lifetime peak and the CPU time of a process (`proc_pid_rusage` through `bun:ffi`, nothing installed); the probe and `scripts/perf.ts` print the footprint beside the RSS, and on Linux only RSS and CPU are available. Compare builds with the footprint and the CPU.

Three more scripts, none of them budgeted, measure what the probe cannot:

| Script | What it measures |
|---|---|
| `bun scripts/perf-real.ts --binary PATH` | The real CLI in a pseudo-terminal against a separate faux-engine daemon: time to the first frame and until a typed key shows in the prompt, key-to-echo latency (before the reply and after the idle minute), client and daemon CPU while an 18 KB reply streams and during 60 s at rest, frames and bytes written per reply, memory after boot, after the reply and after the idle minute, and the time Ctrl+X q takes to exit. `--scenario startup --runs N` only repeats cold launches; `--scenario clients --clients 1,2,4,8` attaches that many terminals (each its own project and session) to one daemon and reports memory per count; `--focus unfocused` sends a focus-lost report before the reply |
| `bun scripts/perf.ts --build-to DIR`, `--prebuilt DIR` | Builds the CLI and the probe once into `DIR`, and runs the probe on those binaries, so builds can be compared without compiling again |
| `bun scripts/perf-ab.ts --a DIR --b DIR --out DIR` | Alternates two prebuilt builds over N pairs (order swapped every other pair), runs the real-CLI session and the probe, and prints each metric's median and range per build, flagging a median outside the other build's range. Raw runs stay in `--out` (keep it outside the repository) |

Reading the A/B tables: a flag on a metric whose code did not change (a scroll frame after a change to streaming) is the noise of five runs; repeat that metric before believing it. The exit time after a long session is bimodal on this machine (about 9 or 23 ms in both builds); the exit time of a cold launch is a stable 9 ms.

## Attribution A/B (`scripts/perf-attrib.ts`)

The macOS footprint of a whole process moves 5 to 10 MB between identical runs (after a reply: a 8.7 MB spread over six runs of one build), so a 2 MB difference needs a dozen rounds per side and still does not say what grew. `perf-attrib` measures the parts, most of which do not move between identical runs, in one session per side on the offline faux engine (no login, no network, throwaway HOME and data):

```
bun scripts/perf-attrib.ts --base REF|BINARY --cand REF|BINARY [--rounds 2] [--rest 20] [--layout solo|split] [--json] [--markdown] [--out DIR] [--keep]
bun scripts/perf-attrib.ts --calibrate BINARY [--rounds 3]       # same build on both sides; rewrites scripts/perf-attrib-noise.json
bun scripts/perf-attrib.ts --rescore DIR [--markdown] [--write-noise]   # score runs saved with --out again
```

A `REF` is any commit: it is built in a temporary `git worktree` (`bun install --frozen-lockfile`, `scripts/build.ts`) that is removed at the end.

A `BINARY` is copied and never touched. Sides alternate within each round.

`solo` (default) is the terminal hosting the daemon, as a user runs it, the one the skill's baseline measures; `split` is a terminal plus a daemon process of its own, with `tui.*` and `daemon.*` metrics.

| Metric (names in the JSON) | How | Noise between identical runs |
|---|---|---|
| `*.heap.type.<Type>` | JS object count per type, `bun:jsc` `heapStats()` after a full GC | none for most types (0 for the median) |
| `*.rest.ctor.<kind>:<Name>.bytes/.count`, `js_live_b`, `js_code_b` | bytes per constructor from a V8 heap snapshot at rest; `js_live_b` is the sum without compiled code (JIT timing moves compiled code by up to 1 MB) | `ModuleRecord` 85 B; `js_live_b` 38 KB; `code:*` up to 0.7 MB |
| `*.heap.size_b`, `extra_b`, `objects`, `protected` | `heapStats()` totals | `size_b` 1.2 MB, `objects` 0.9 % |
| `*.region.<Name>` | dirty plus swapped MB per region, `vmmap --summary` (macOS) or `smaps_rollup` (Linux) | 0.1 to 0.6 MB per region |
| `*.fp_mb`, `peak_mb`, `rss_mb` | `scripts/perf-proc.ts`; RSS is shown, never judged | footprint 1.4 MB ready, 4.8 MB rest, 8.7 MB after a reply |
| `*.cpu_ms.ready/after/rest` | CPU from spawn to ready, for the reply, for the idle seconds | 40 / 135 / 20 ms |
| `disk.bytes`, `disk.table.<name>` | bytes of every column of the session's rows, as `bench/real.ts` | 0 |
| `binary.bytes` | size of the file | 0 |
| module list | `require.cache` of the ready process; a compiled build's chunks have hash names, so they are told apart by size | 0 |

Memory is taken before the heap probe at each phase and the probe (a collection, and the snapshot at rest) after it, so a phase is never measured through its own probe; the later phases carry the same probe on both sides.

The probe is `scripts/perf-attrib-preload.ts`, loaded with `BUN_OPTIONS=--preload` by the script only. The product has no hook for it, so a build that is not being measured has no timer, handler or import to pay for (`perf-attrib.test.ts` checks that nothing under `apps` or `packages` reads the dump variable and that the preload registers nothing without `PERF_ATTRIB_DIR`). It also works on binaries built before this script existed.

### Calibrate noise

 `--calibrate` runs one build against itself and stores, per metric, the widest spread (max minus min) seen in `scripts/perf-attrib-noise.json`. A comparison flags a metric when the difference of the medians exceeds 1.5 times that spread (a floor of 0.2 MB applies to memory).

Metrics calibration never saw get 5 % of their value with a floor per unit.

Recalibrate after changing the machine, the Bun version or the script's scenario. The committed file was measured with `solo`; `split` metrics reuse it where the names match and fall back to the default otherwise. A shorter recalibration never narrows the file: each metric keeps the widest spread of the runs it replaces and the new ones (2026-11-07: 6 runs of main 5fc825e5 on a loaded machine moved `tui.cpu_ms.after` from 165 to 1,029 ms, 7.4 to 8.4 s for the same build).

Not done: CPU by function (`--cpu-prof`); CPU is reported per phase only.

### Read the output

 `--markdown` is a compact table with the verdict on its first line, ready for a review; `--json` is versioned (`schema`) and carries every metric as `{base, cand, delta, threshold, status}`.

The verdict is `igual` (nothing above the noise), `baja X`, `nota X` or `sube X`, followed by the regions, object types, constructors and disk tables that explain it. Only totals make a `sube`: a process's footprint, CPU in a phase and the bytes a session stores. A rise inside (JS heap counts and bytes, protected objects, the binary's size) with every total within the noise is a `nota`: shown, never a finding. The exit code is 1 when the verdict is `sube` (CI or a reviewer treats it as a finding) and 0 otherwise.

The report also prints the skill's reference line (real model, 2026-11-03: footprint 64 / 66 MB, peak 80 MB, 2.6 KB per session); the faux engine writes less per session and a tool-less reply, so that line orients and does not gate. The optional mode with a real login is not implemented here: use `bench/real.ts` of the skill for it.

### Interpret a finding

Reading a report: a `nota` (a few hundred objects, a protected object, tens of KB of JS, the binary) is a real, small cost of new code that no total shows; a `sube` in a footprint or region row with the JS metrics flat is a native allocation (a buffer, a mapping, a child) and needs `--layout split` or a profile. Rows that are all `same` with a footprint difference in the raw numbers mean the footprint difference was noise.

## Budgets

`scripts/perf-budgets.ts` holds them and `scripts/perf.test.ts` fails when a run exceeds one (rules unit-tested, and the compiled measurement for 0, 1,000 and 10,000 messages, about 15 s).

They are measured values plus headroom: RSS about 1.25x, frame times and start-up 4x (the real frame limit is 16.7 ms). Raise one only with the reason in the commit.

The numbers are macOS ones; on Linux x64 every absolute RSS budget is 25 MB higher (`PLATFORM_RSS_MB`: the same binary measures about 22 MB more there and grows the same), growth budgets are not.

### CI time budgets

**On a CI runner** the same budgets are developer-machine numbers, so the CI workflows (`.github/actions/checks`) set `MENDCODE_TEST_TIME_SCALE=3`. Every wall-clock budget in the tests goes through `scripts/test-budget.ts` (`budgetMs`, `timeScale`) and is multiplied by it; `scripts/test-shards.sh` raises bun's 5 s per-test timeout by the same factor.

Memory, byte, count and growth budgets are never scaled, and nothing sets the variable locally.

With it set, the 2,000-session disk budget (`packages/store/test/disk-budget.test.ts`, about 50 s here, over 4 minutes on a CI disk) runs on 500 sessions against 25 % of the byte budget: bytes per session, the delta count and the shrink on compaction are still asserted; what only a developer's full run proves is that nothing grows faster than linearly at 2,000 sessions.

### Historical measurements

Measured on Apple silicon, Bun 1.3.13, compiled binary, faux engine:

| | 0 msgs | 1,000 | 10,000 |
|---|---|---|---|
| Daemon RSS idle / with client | 96 / 103 MB | 96 / 117 | 96 / 129 |
| Client RSS idle / after use | 64 / 104 MB | 70 / 132 | 70 / 131 |
| First frame | 61 ms | 84 | 86 |
| Stream frame p95 | 2.8 ms | 5.5 | 3.9 |
| Scroll up / down p95 | 1.8 / 1.5 ms | 3.8 / 3.6 | 2.6 / 2.4 |

Before RAM round 2 (2026-10-03, same machine): daemon 120 / 128, 120 / 142, 120 / 152 MB; client 66 / 125, 74 / 164, 75 / 153 MB. Frame p95 rose by about 2 ms because one frame in eight runs the client's collection (below); the budget is 16.7 ms.

`help` takes about 95 ms. History size does not move idle memory: the client lays out a window of 400 blocks and the daemon pages the event log.

### Solo mode (one process)

`bun scripts/perf.ts --mode daemon,solo` runs both shapes (`--mode solo` alone works too); solo hosts the daemon inside the probe, like a terminal started with no daemon (`--process solo`; the setting `processMode: auto`, the default in every tier, does the same when no daemon is running; `daemon` keeps two processes, and the probe's two-process runs below measure that shape, see [the design](design/memory-single-process.md)).

The program prints the load average before and after and asks for a repeat above 3. The run below, 2026-10-05, had load 5.5 to 5.7 on a shared machine, after `--splitting` and the store paging change:

| Solo, probe | 0 msgs | 1,000 | 10,000 |
|---|---|---|---|
| Process RSS idle / after use | 113 / 148 MB | 125 / 207 | 133 / 216 |
| Hosting the daemon / first frame | 95 / 180 ms | 98 / 196 | 95 / 210 |
| Stream frame p95 | 5.6 ms | 9.0 | 9.1 |
| Scroll up / down p95 | 4.5 / 4.6 ms | 7.4 / 6.7 | 8.4 / 6.9 |

The same run in two processes (daemon + client): 142 / 195 MB, 147 / 243, 148 / 249; scroll p95 1.5 to 3.8 ms, stream 2.8 to 5.3.

The probe understates a real client; with the real CLI in a pseudo-terminal (split build, load 3 to 8) two processes took 167 / 188 MB and solo 124 / 145 MB with 0 messages, and 187 / 216 against 141 / 165 with 1,000.

`PERF_BUDGETS_SOLO` holds the solo budgets (RSS 170 / 270 MB, hosting 400 ms, first frame 840 ms, frame p95 15 to 27 ms), and `--check` enforces them.

The extra solo frame time is the daemon sharing the thread; the client's collection grows from about 1.7 to 4.5 ms with both heaps in one process.

## Findings

### Bun 1.3.13 → 1.4.5 (2026-11-24)

Same commit, compiled with each Bun, Apple M4 Pro, macOS, darwin-arm64. Earlier sections that name Bun 1.3.13 were measured on it and are kept as they were.

- **Bun 1.4 on macOS reports the physical footprint as `process.memoryUsage().rss`** (111.6 MB against 127.6 MB from `ps` in the same process). The client probe (`scripts/perf-client.ts`) and the daemon's diagnostics (`packages/daemon/src/resident-memory.ts`) read the RSS through `proc_pid_rusage`, so the RSS budgets keep their meaning. Linux is unchanged.
- **The executable is 25.8 MB larger**: the runtime grew from 63.1 to 88.7 MB, and the binary from 72.96 to 98.74 MB.

Real terminal in a pseudo-terminal, one real turn on a cheap model (`real.ts mendcode-balanced`), seven alternating rounds a side, median [range]:

| | Bun 1.3.13 | Bun 1.4.5 |
|---|---|---|
| Turn CPU | 1.94 s [1.54–2.34] | 1.30 s [1.11–1.44] |
| CPU over 30 s at rest | 0.28 s [0.26–0.33] | 0.19 s [0.15–0.21] |
| RSS / footprint at the ready prompt | 127 / 63 MB | 105 / 49 MB |
| RSS / footprint after the reply | 136 / 66 MB | 120 / 55 MB |
| Footprint at rest / lifetime peak | 64 / 75 MB | 53 / 59 MB |
| Disk per session | 2690 bytes | 2693 bytes |

Throwaway HOME, ten alternating runs: `--version` 42.3 → 34.2 ms, `session list --json` against a running daemon 50.7 → 40.4 ms. A daemon with no terminal used 0.2 s of CPU a minute on 1.3.13 and 0–0.1 s on 1.4.5. `scripts/perf.ts` (two alternating runs, load about 3): daemon idle RSS 91–94 → 72 MB and footprint 51–53 → 35–36 MB; terminal footprint after a stream at 10,000 messages 87–90 → 48–55 MB; solo footprint after a stream at 10,000 messages 140–144 → 75–80 MB; first frame at 10,000 messages 177–186 → 135–144 ms.

### Against pi, Claude Code, Codex and OpenCode (2026-11-25, Bun 1.4.5)

Installed `mendcode` (98.75 MB, source revision `aca4e43b`) and the peers as installed on the machine: pi 0.85.1, Claude Code 2.1.330, Codex CLI 0.166.0, OpenCode 1.19.3. Apple M4 Pro, macOS 27.0, load average 0.5 to 9.7 (median 1.2) over the runs. `real.ts` in a pseudo-terminal 160×45, a temporary HOME with only that tool's login copied in (Claude Code keeps its login in the keychain, so it ran on the real HOME with no user settings or MCP servers), gpt-6-luna (Haiku for Claude Code), the same read-only question over a small project. Five rounds, the tools alternating inside each round; median [range]. Memory is the tool's whole process tree at the prompt (after 12 s) / right after the reply.

| | RSS, prompt / reply (MB) | Footprint, prompt / reply (MB) | Turn CPU (s) | CPU over 30 s at rest (s) | Disk per session |
|---|---|---|---|---|---|
| MendCode minimalist | 103 [103–104] / 122 [116–127] | 48 [47–48] / 54 [52–58] | 1.32 [1.15–1.47] | 0.21 | 2.6 KB |
| MendCode balanced | 104 [103–104] / 121 [113–122] | 48 / 54 [53–54] | 1.29 [1.08–1.35] | 0.20 | 2.7 KB |
| MendCode full | 106 [105–107] / 122 [117–127] | 49 [49–50] / 53 [53–55] | 1.23 [0.92–1.33] | 0.21 | 2.7 KB |
| pi | 133 [132–134] / 141 [140–141] | 81 [79–82] / 89 [88–89] | 0.44 [0.35–0.48] | 0.00 | 2.85 KB |
| Claude Code (Haiku) | 299 [280–338] / 328 [306–394] | 158 [152–171] / 167 [161–178] | 1.28 [1.20–5.59] | 0.47 | 315 KB |
| Codex CLI | 331 [314–342] / 577 [549–601] | 230 [213–242] / 413 [343–437] | 2.62 [2.33–3.15] | 2.63 | 110 KB |
| OpenCode | 1,418 [1,327–1,500] / not measured | 690 [667–720] / not measured | not measured | not measured | not measured |

Peak footprint over the run: MendCode 59 to 60 MB, pi 98, Claude Code 179 (its two processes), Codex 561.

- **OpenCode** answered no turn: its copied login was rejected (`Token refresh failed: 401`), so only the prompt row is a measurement.
- **Codex** was started with `-s workspace-write`, not `-s read-only`: with 0.166.0 and `-a never`, `read-only` made the model decline to read the file, so no turn ran. Its first run, with `read-only`, is not in the table.
- One Claude Code round took 5.6 s of CPU; the other four took 1.2 to 1.4 s.

Install size (`du -sk` of what the installer put on disk, in decimal MB): MendCode 98.8 (one binary, 25.8 MB more than on Bun 1.3.13), OpenCode 144.8 (the `opencode-ai` package), pi 171.2 (the package and its dependencies in the pnpm store, without Node), Claude Code 363.8 (one version of the binary), Codex CLI 426.8 (the 0.166.0 release directory, binary 269.0). `--help`, median of seven alternating runs, temporary HOME: MendCode 34 ms, pi 21 ms, Claude Code 61 ms, OpenCode 256 ms, Codex CLI 12 ms.

Help and version answers (2026-12-10). `scripts/build.ts` runs the program from source once for `--help`, `help`, `--version` and each command's `<command> --help` and `help <command>`, and the binary carries the answers that printed to stdout alone and exited 0 (`scripts/help-table.ts`, packed as gzip: about 33 KB more binary). `apps/cli/src/entry.ts` prints those for exactly those arguments (`-h`/`-v` included) before anything else loads, writing to the descriptor rather than through `process.stdout`, whose stream costs more than the rest of such a start; every other argument list, including help with global options such as `--dir`, runs the full program. A cross-build carries no table. Medians of 40 alternating warm runs, temporary HOME, Bun 1.4.5 build, Apple silicon: `--help` 33–38 ms before, 7.2–7.8 ms after (`--version`, `session --help`, `daemon --help`, `run -h` the same), Codex CLI 0.166.0 `--help` 9.2–10.8 ms in the same runs. A Bun 1.3.13 build starts at about 12 ms before any of its code runs, so its help takes 13–15 ms. The first start of a freshly copied binary is dominated by the system's check of the new file (about 1.1 s for MendCode, 2.8 s for Codex CLI's larger binary), the same with or without this path. A `--bytecode` build was 30.4 MB larger (129.6 MB), so it was not adopted.

Real CLI in a pseudo-terminal against a running daemon on the faux engine (`perf-real.ts --scenario startup --runs 8`, empty session, `--no-pure`): first frame 138 ms [133–149], 145 ms until a typed key shows. One process with no daemon running (balanced tier, temporary HOME, eight cold launches): first frame 251 ms [245–254]. These are new measurements with this method; earlier first-frame figures from the real CLI used a different rig and are not comparable with them.

### MendCode's tools inside Claude Code and pi (2026-12-11)

The same five tasks on a small fixture project (find a function's callers, what breaks on a rename, how a computation works, a file's exports and calls, remember a project fact), each a fresh session on a fresh copy, run headless (`mendcode dev run --format json --dangerously-skip-permissions`) on a temporary data directory. Counts come from the recorded tool-call items and token usage of each run; one run per task and harness. Before: the build before `0f6a12b3`; after: `0f6a12b3`.

| | Before | After |
|---|---|---|
| Claude Code (claude-sonnet-5-5, `claudeContext` lean): tokens per run | 165k | 114k |
| Claude Code: wall time for the five tasks | 141 s | 50 s |
| Claude Code: ToolSearch calls (to find MendCode's tools) | 5 | 0 |
| pi (gpt-5-mini through a gateway): MendCode tool calls | 0 | 15 |
| pi: text searches (grep, rg, find) | 6 | 1 |

Claude Code saw the graph lookups and `remember` from the start instead of behind its tool search, and pi had no MendCode tools before. pi's wall time is not compared: its after runs waited on the gateway's per-minute rate limit.

### Code graph on a large monorepo (2026-12-11)

Measured read-only on a private monorepo (worktrees and vendored copies inside it), revision `92a18292`: the old walk counted 77,669 files and `auto` refused the project as too large; the new walk counts 4,255 real source files (no worktrees, second clones or vendored folders) and `auto` indexes them in 1.3 s. Method: the index gate's verdict and `walkProject` run from a script on that folder, nothing written to it.

### Daemon start on a large data directory (2026-12-11)

A copy of a long-used data directory (a 1 GB database with 3,000 sessions, 9,350 attachment files, a 10 MB PR reviewer ledger, a sync device configured) took seconds to answer after a start, so `/restart` into a new build sat on "switching to the new build…". The daemon ran on the copy in a macOS sandbox with no network and no write access outside the copy; phases were timed with markers in a source run and a 20 ms loop-lag probe.

| Phase (before) | Cost | Now |
|---|---|---|
| Header check of every attachment file (open, read 8 bytes) at store open | 0.3 s warm, 1.8–3.6 s on a busy disk | after listening, one shard folder per loop turn; `privacy.get` runs it first |
| Recovery reads at start: open permission reviews, unfinished agent commands, live sub-agent tasks (parsing all of them), open turns, running dream runs | 0.1–1.4 s each with a cold cache | partial indexes hold only the open rows (none, normally) |
| Automation ledger seed: every workflow payload read and parsed | 0.7 s cold | only the ids are read; a payload only for a workflow the ledger lacks |
| PR reviewer ledger parsed and validated whole, between listening and the first answer | about 0.1 s | after listening; `daemon.status` loads it when asked first |
| A stop with a sync hub out of reach: the live tail's back-off or a connection still opening | 5.7 s (up to the 35 s connect timeout) | the stop ends those waits at once |

Compiled binaries, same copy (each side its own copy of the database after one start), alternating rounds, medians, load 15–30 from other work on the machine:

| | Base | Candidate |
|---|---|---|
| Daemon spawn to socket / to `hello` answered (5 rounds) | 2,102 / 2,221 ms | 312 / 357 ms |
| `daemon.shutdown` to exit, hub unreachable (5 rounds) | 5,731 ms | 49 ms |
| A terminal of the new build opening a 6,000-event chat over an older daemon, to the first frame of the chat (5 rounds) | 849 ms | 527 ms |
| Daemon at rest 30 s after start: footprint / RSS / CPU (3 rounds) | 112–115 / 265–272 MB / 1.08–1.37 s | 104 / 252–256 MB / 0.99–1.29 s |
| Binary | 73,603,808 B | 73,603,808 B |

Ten seconds after start the candidate's footprint is 8–12 MB above the base's: the deferred work (the PR reviewer's ledger, the header check) runs at 2 s instead of during start; by 30 s it is below. The partial indexes cost one database page each (five pages per data directory) and add nothing per session. With the database file's pages not cached (a fresh copy, 2 rounds), spawn to `hello` was 1,159–1,173 ms on the base and 546–558 ms on the candidate.

### Empty-chat cleanup at daemon start (2026-12-12)

At start the daemon removes the empty chats earlier runs left (`packages/store/src/empty-sessions.ts`). The query asked every untitled root chat about each of the 54 tables with a `session_id` column, in creation order. Its plan showed why it read so much: the root step scanned all of `sessions`, the child check scanned `sessions` again per chat (no index on `parent_id`), and 10 tables (the usage tables, keyed by day first) were scanned whole per chat. On a long-used data directory most untitled chats are kept by a Dream digest, the 9th table asked, and one by a sync record, the 52nd, so every start probed them again.

Now the check runs in two steps. The first starts from a partial index of untitled root chats (`sessions_blank`) and asks the tables a session's key reaches, the ones keyed by the session alone (drafts, digests, sync records) first. Only the chats still empty after that are compared with the child sessions and the day-keyed usage tables, each read once into a set. The result is the same set of chats: on the copy, `list`, `has` and `hideEmpty` agreed with the old query for every option, every one of 836 directories and every session (9,374 checks), with and without the chat the start removes. `has` for one chat keeps the per-chat form.

A read-only `.backup` of the 1 GB database (3,013 sessions, 27 untitled root chats), the query alone, each round on an APFS clone so the first run reads from disk (cold) and a second process on the same clone finds the file cached (warm); 7 alternating rounds, medians:

| | Base cold | Candidate cold | Base warm | Candidate warm | Pages read (base / candidate) |
|---|---|---|---|---|---|
| One empty chat to remove | 126.8 ms | 101.4 ms | 9.8 ms | 5.8 ms | 859 / 757 |
| Nothing to remove (the next start) | 116.1 ms | 22.4 ms | 8.8 ms | 1.9 ms | 830 / 144 |

With a chat to remove, most of the remaining reads are the usage tables and `sessions` read whole to prove that chat has nothing there; an index on those would remove them but costs bytes on every usage row and child session, so it is not added. The new index holds untitled root chats only: one page per data directory, nothing for a titled chat (the real-session disk test: 2,480 / 2,525 B per session before, 2,479–2,483 / 2,523–2,533 B after, within its run-to-run spread).

### Chat switches on a large data directory (2026-11-22)

A copy of a long-used data directory (hundreds of sessions, a few hundred sub-agent tasks, a dozen projects with code-graph caches) stalled the daemon on every chat switch. What held the loop, measured with a 20 ms lag probe and CPU profiles of the daemon on the copy (fake engines, private HOME):

- **The model catalog was rebuilt on every lookup.** Each engine event, global event and tree node resolved a model, and each resolution rebuilt the whole catalog with a settings read per provider: one switch made 866 catalog builds and 9,555 settings reads. The catalog is now built once per turn of the event loop (`oncePerTurn`, `packages/daemon/src/models.ts`), and a settings read parses a kept JSON text instead of cloning (ACP agents are read only when their file changes).
- **Bun's statement cache keeps only the first 20 SQL texts**; the store has hundreds, so most reads compiled their SQL each call. `private-database.ts` keeps up to 400 statements by text.
- **`session.tree` read every task and scanned every session per node** (300–400 ms, asked about three times per switch by the right sidebar). The tree reads the tasks and the parent index once (`sessionChildIndex`, `tasks.list(parent)`), and the sidebar no longer resends a question still in flight.
- **`session.changes` started `git diff` synchronously per changed file** (100–140 ms per request). Diffs are kept by content (128 entries, 1 MB of text).
- **One long read froze every terminal.** SQLite runs on the daemon's only thread, so a report over a 3 GB database held it for up to 14 s. Long answers now wait in one line and work 8 ms at a time (`packages/daemon/src/pacer.ts`); reports that are a single long query run in a short-lived `__report-host` process with a read-only connection (`report-hosted.ts`, databases over 32 MB that are not encrypted). An encrypted database lives in the daemon's memory, so its reports still run there.
- **The Galaxy code overview loaded a project's whole graph into the daemon** (about 90 MB of heap per project, two kept for ten minutes). A short-lived `__codegraph-overview` process draws it and the daemon keeps only the drawn overview with a walk hash ([code graph](code-graph.md#overview-for-the-galaxy-panel)).
- **Each streamed delta committed on its own.** Deltas now share a commit for 25 ms (`group` in `private-database.ts`, daemon only).

Compiled binaries, same copy, two alternating rounds, base → candidate. Replay of the terminal's recorded switch commands over 12 project chats, 12 bot chats and 12 sub-agents, twice, with the Galaxy overview on each:

| | Base | Candidate |
|---|---|---|
| Project switch median / p90 / max | 203–255 / 821–961 / 1206–1344 ms | 82–85 / 119–122 / 183–186 ms |
| Sub-agent switch median / p90 | 191–220 / 823–946 ms | 77–79 / 128–135 ms |
| Bot switch median | 110–129 ms | 72–75 ms |
| Galaxy overview median | 62 ms | 66–67 ms (first spawn of a project up to 0.85 s, off the loop) |
| Loop blocks over 100 ms after start-up | 41–57, max 0.59–1.03 s | none (start-up only, max 153 ms) |
| Daemon after the replay: RSS / footprint | 1225–1248 MB / 306–336 MB | 436–464 MB / 141–145 MB |
| Daemon at rest after start: RSS / footprint | 163 MB / 58.2 MB | 163 MB / 58.5 MB |

The compiled terminal attached to that daemon, 40 sidebar switches 1.2 s apart (two rounds): terminal CPU 7–10% → 7–11%, daemon CPU 19–21% → 14%, terminal footprint 41.2–42.4 → 42.4–43.0 MB (within the spread), highest RSS 97–100 → 110–114 MB (more of each chat arrives within the 1.2 s; RSS is shown, not judged), terminal CPU at rest afterwards 4–9% → 3–4%.

Streaming, three fake Claude sessions at about 275 events a second for 15 s (source runs, three rounds): daemon CPU 24–40% → 28–30%; the spread of the base runs is wider than the difference, so the gain is small. Binary 72.717 → 72.734 MB (the overview host and memo code).

What stays above 100 MB after the replay: the live JS heap is 37 MB (heap snapshot), the rest of the footprint is WebKit malloc pages kept after the replay's peak (dirty 107 MB, peak footprint 227 MB) and `IOAccelerator` (12–80 MB, varies between runs of the same binary). RSS also counts the mapped binary and clean pages.

### Compiled runtime baseline

Start-up loads less code (2026-11-05). The terminal, which hosts the daemon, evaluated about 5.1 MB of JS source at start, including HTTP/REST, GitHub and PR review, engines and providers a session does not use, MCP, LSP, loops, Dream, the code graph, terminal pages, daemon helpers and all 64 Zod locales.

Each now loads on first use (Zod keeps only English through a patched dependency). Compiled build, balanced tier, logged in, one real reply, medians of 3 alternating runs (`real.ts`), before → after, with pi on the same runs: RSS at the prompt 135 → 127 MB (pi 133), footprint 69 → 62 MB (pi 82), peak footprint 82 → 73 MB (pi 99), after the reply RSS 146 → 139 MB (pi 140) and footprint 71 → 65 MB (pi 89), disk per session unchanged (2.64 KB; pi 2.86 KB), binary 71.995 → 71.814 MB.

CPU of the first turn rose 1.02 → 1.09 s because the deferred modules load during it; the owner accepted that cost.

### Compiled runtime baseline

The store prepares SQLite statements on first use, not when its modules declare their queries at open (`packages/store/src/private-database.ts`). Used statements stay cached, and privacy-mode connection replacements reprepare them on demand; transactions and synchronous store APIs are unchanged.

The regression test `packages/store/test/lazy-statements.test.ts` counts native statement identities: a fresh store fell from 222 to 38, and reopening prepares 32 (Bun 1.3.13, empty store; the test caps either at 45). It also checks reuse, rollback, bound parameters and privacy switches.

This defers native allocations, not module evaluation: before/after `bun build --splitting --minify --target=bun --metafile=dist/probe/meta.json --outdir dist/probe/split apps/cli/src/entry.ts` kept the same 1,088 inputs in the static chunk closure of CLI entry, CLI main and hosted daemon main (excluding dynamic feature imports): no files removed, 0 KB deferred, 4,287,052 to 4,287,053 bundled bytes.

A split build alone cannot measure the memory saving; these checks do not launch MendCode or establish a live-prompt footprint reduction.

### Compiled runtime baseline

The terminal's Help, Models and Environment pages now join the first-use page registry; the Tasks page no longer loads just to format live task usage. Model search also preloads its return page before it can draw.

CLI help text stays behind command use: daemon/docs parsing loads only for matching words, TSM parsing after `/tsm`, and transport parsing shares only the small GitHub invocation check rather than its full parser. The start screen, prompt and saved logo fonts remain synchronous.

The command catalog stays eager because dispatch and feature gating use it, not just the slash menu. Split-build metadata against `1e37c0fe` shows 5,527,419 → 5,471,647 bytes in the static closure of the solo-terminal roots (55.772 KB less minified code); ten files totaling 102.351 KB of source leave it.

This is build-graph evidence, not a measured footprint or first-frame timing improvement; no CLI or daemon was launched. See the [file list, reproduction and checks](../task-evidence/lazy-cli-pages/README.md).

### Compiled runtime baseline

The daemon defers native computer and headless browser controls until the first operation, not when a tool port is requested. Concurrent first calls share one control, and shutdown during loading still stops it; an unused control is never loaded just to shut down or forget a session.

Extension session/dialog adapters load only for a daemon extension, plugin adapters only for a plugin, and preflight only for an extension file. Git mutations, setup import, database queries and diagnostic snapshots load their command helpers on demand.

These boundaries preserve the same permissions and feature switches. Split-build evidence against `1e37c0fe` (Bun 1.3.13), without executing MendCode:

```sh
bun build --splitting --minify --target=bun --metafile=dist/probe/meta.json --outdir dist/probe/split apps/cli/src/entry.ts
```

Run before and after, preserving the first metafile as `dist/probe/before.json`. Follow static output imports from the entry, CLI main, daemon main, solo host and terminal modules named by `loadTerminalModules` in CLI main; do not follow optional dynamic imports.

`packages/daemon/test/startup-graph.test.ts` checks these same roots and the deferred helpers, including shared chunks. Their JavaScript totals were **5,533,031 → 5,436,773 bytes**, a net **96.258 KB** reduction (decimal KB), including the new lazy wrappers. Files no longer reachable from those roots:

| Files under `packages/daemon/src/` unless noted | Original source KB |
|---|---:|
| `computer.ts`, `computer-sessions.ts`, `computer-accessibility.ts`, `computer-program.ts`, `computer-hints.ts`, `computer-app.ts`, `computer-native.ts` | 70.543 |
| `browser.ts`, `browser-cdp.ts`, `browser-scripts.ts` | 38.862 |
| `extensions/plugin-adapter.ts`, `extensions/plugin-tool.ts`, `extensions/session-api.ts`, `extensions/dialogs.ts` | 21.459 |
| `git-commit.ts`, `git-init.ts`, `git-publish.ts`, `git-push.ts`, `git-pr.ts`, `setup-import.ts`, `debug-db.ts`, `diagnostics.ts` | 56.631 |
| `packages/extension-api/src/preflight.ts` | 2.458 |

Total removed TypeScript source: **189.953 KB**. The computer Swift asset's reference also leaves startup; its 86.631 KB of source is **not** counted as evaluated JavaScript. This is build-graph evidence, not a runtime footprint measurement. History/export and provider catalogs retain synchronous consumers; ACP registry names are read by the synchronous model catalog, and usage-reset parsing is also imported by PR review.

Those boundaries remain unchanged here, as do other lanes' REST, engine, GitHub/reviewer, workflow, MCP/LSP, loop, dream and code-graph modules.

### Fixed

streaming re-rendered the whole answer's markdown at every delta, so a frame cost grew with the answer (p95 20 ms at 18 KB). `renderMarkdown` now keeps the rows before the last safe blank line and renders only the tail; p95 is about 4 ms and flat.

A differential test (`apps/cli/test/markdown-settled.test.ts`) checks it against the whole renderer on generated documents, chunk by chunk.

### Fixed, daemon

the protocol's zod schemas. Importing all ~900 of them cost 301k heap objects and 47 MB RSS in the compiled binary (a 33 MB process grew to 81 MB; now 44 MB). Every schema is built the first time something touches it (`packages/protocol/src/lazy.ts`: `lazySchema(() => z.strictObject(...))`, a stand-in that forwards to the real schema, so `parse`, `.extend`, `.shape`, `z.infer` and composition work unchanged).

Importing the protocol builds 20 of them; an idle daemon builds about 50 (settings and provider config); each command a client sends builds only its own, because `decodeFrame` and `parseCommand` look the command up in `COMMAND_SCHEMAS` by `type` instead of walking the 370-way union (`Command` itself is still the full union, built for documentation and for the error text of an unknown `type`).

Rules: a wrapper schema (`z.lazy`, `.optional()`, `.transform()`, `.pipe()` at the root) is not wrapped, because zod's JSON Schema output finds those by identity; `packages/protocol/test/lazy-schemas.test.ts` converts every export to JSON Schema, compares `decodeFrame` and `parseCommand` with the full schemas, and counts what an import and a command build.

All 923 exports produce byte-identical JSON Schema before and after.

### Fixed, client

the RSS that grows over the first frames was not JS data (the heap stays near 8 MB) but garbage the runtime collects late: a frame builds a few hundred KB of rows, spans and strings, and the process keeps asking the OS for fresh pages until a collection runs (`footprint` on a paused client reported 36 MB physical and 45 MB reclaimable of the 110 MB `ps` showed).

The screen now runs a full collection after every 8th drawn frame (`apps/cli/src/ui/memory-governor.ts`; about 2 ms on a 10 to 25 MB heap, 1% of a 60 fps stream); `MENDCODE_GC_FRAMES=N` changes the interval and `0` turns it off.

A collection costs time in proportion to the heap, so one that takes more than 4 ms stretches the wait to the next in proportion (a 250 ms collection on a large heap waits 62 intervals); on the shared heap of a `bun test apps/cli` process, two image tests that draw a hundred frames through a real screen went from 1 s to 8 s locally and past the 15 s limit on a CI runner before that.

While the window is dragged every frame lays the chat out again. Those frames ask for a background collection every fourth one and count half towards the full one. Measured on 2026-12-21 (compiled binary in a PTY, 1,000 messages, 150 sizes 16 ms apart, medians of three alternating rounds): at the bottom of the chat CPU went from 1,054 to 858 ms and the peak footprint from 61.7 to 57.1 MB; reading further up CPU was 695 against 720 ms.

Row encoding no longer allocates an object per cell for ASCII and narrow text (`takeCells`).

### Fixed, client

scrolling up through a long history laid out every block it passed and kept all their rows (about 5 KB of heap per message; 56 MB of heap and 335 MB RSS in a source run that scrolled 1,500 pages through 10,000 messages, with scroll p95 at 10 ms).

The transcript now keeps rows for the 600 most recently drawn blocks and keeps only the row count of older ones (`ROWS_CACHE_BLOCKS`); a block is laid out again when it comes into view. The same run: 28 MB of heap, 248 MB RSS, scroll p95 4.7 ms.

### Fixed, both

`bun build --compile --splitting` makes the modules a session rarely touches lazy chunks inside the executable: the compiled client uses about 22 MB less and the daemon about 10 MB less (the real CLI in two processes: 200 to 167 MB idle).

### Fixed, both

reading a page of history cost time proportional to the history before it (the `events_read` view cannot be cut by LIMIT), 21 ms per page at 10,000 messages; each branch is now cut before the merge (`eventsPage`, `packages/store/src/store.ts`): 0.2 ms, and the solo scroll p95 went from 34 to 8 ms.

### Fixed, daemon

after hours of real turns (2 sessions, Claude Code and native) the daemon stood at 305 MB RSS and 216 MB physical footprint (387 MB peak), with 60 MB of live heap; one full collection brought RSS to 164 MB.

Turns leave their requests and streams as garbage that JavaScriptCore collects late. The daemon now runs one full collection 30 s after it goes idle (no turn, job or engine task running; a new idle moment restarts the wait; `packages/daemon/src/idle-gc.ts`).

RSS counts memory that the physical footprint does not (the binary's clean code pages and pages the kernel can take back), so the two differ by a roughly constant amount for the same binary: in the case above 89 MB (305 RSS against 216 footprint), and for an idle daemon on the faux engine with no client 41 MB (97 MB RSS against 56 MB footprint, macOS, compiled binary, median of five runs of `bun scripts/perf.ts --mode daemon --messages 0`, 2026-11-02).

Compare builds with the footprint; RSS also moves with what the kernel has compressed or dropped, and the real CLI's client RSS after 60 s idle ranged from 55 to 85 MB between identical runs while its footprint stayed at 29 to 33 MB.

### Tried, no gain

a full collection in the daemon two seconds after a burst of commands (RSS unchanged; commands leave little garbage, turns do), and SQLite `cache_size` 1, 2 and 8 MB (no signal above the noise at load 8 to 9).

Both left as they were.

### Fixed, daemon

the code graph kept the whole text of every scanned file. The names the scanner returns are slices of the file, and a slice keeps its source alive; on a 2,873-file repository the records held 73 MB of heap after the scan (the cache file is 7 MB) and indexing peaked at 419 MB RSS.

Each record is now copied through JSON (`scanFile`, `packages/codegraph/src/indexer.ts`): 17 MB after the scan, 32 MB with the graph built, 274 MB peak. Only the two most recently asked projects stay built in memory (`MAX_PROJECTS_IN_MEMORY`) and one nobody asked for in 10 minutes is dropped (`IDLE_DROP_MS`); the next question rebuilds it from its cache file.

### Fixed, both

JIT tiers. A terminal restarts itself once at start, in place (`execve`, the same pid and terminal, before anything is drawn), without the DFG and FTL tiers; the daemon starts without FTL only (`LEAN_JIT`, apps/cli/src/launcher.ts).

Measured (compiled, 0 / 10,000 messages): client idle 63 / 69 → 52 / 59 MB and after use 126 / 155 → 93 / 111 MB with stream p95 under 8 ms; daemon idle 92 → 88 MB; a cold index of 2,873 files 1.7 → 1.8 s and its peak about 40 MB lower (without DFG too it took 2.5 to 3.9 s, so the daemon keeps it).

A terminal that hosts the daemon (solo) takes the daemon's setting. Each process drops the variables once started, so the daemon, agent shells and editors get the user's environment. `MENDCODE_JIT=1` keeps every tier, `MENDCODE_JIT=0` turns the JIT off.

### Fixed, daemon and solo terminal

the daemon's JIT environment now also compiles a function to machine code only after 16 times the usual warm-up (`thresholdForJITAfterWarmUp` 8000, `thresholdForJITSoon` 2000, the terminal's values), with the DFG tier left on. Hosting the daemon compiled the daemon's one-shot startup code (a first-run burst of commands runs the daemon's very large command handler once), and that compiled code, not the heap, held the memory: the fresh-HOME prompt measured as in the README (`tmux` 160 by 45, 12 s, summed `ps` RSS) went from 178 to about 154 MB RSS (footprint 108 to 94 MB), flat for any warm-up from 8000 to 50000.

Where the memory is, measured on a compiled binary (macOS, Bun 1.3.13): the Bun runtime with the 70 MB bundle embedded and nothing evaluated 22 MB RSS (7 MB footprint); evaluating the terminal's import graph 45 MB (20); evaluating every module the daemon and the terminal import 80 MB (47); the running solo prompt about 154 MB (94), the difference being the first frame, the first-run commands and the garbage they leave (a full collection after the prompt lowers the footprint by about 30 MB but not the RSS, because the freed pages stay resident until the kernel takes them).

Tried, no gain: JSC heap growth factors, `numberOfGCMarkers` (worse), mimalloc purge options, `jitMemoryReservationSize` (a small reservation only stops compiling), one collection after the first frame or while modules load (4 MB at most, inside the noise), `BUN_JSC_useBaselineJIT=0` (-12 MB, but every function stays in the interpreter).

### Fixed, client

an imported pet. A 30-frame, 352-pixel pet was kept fully inflated (14 MB of RGBA), its cache was inflated whole and then copied frame by frame, and finding the box every frame shares read all of them.

The cache (format 4, `apps/cli/src/pets/sprite.ts`) now deflates each frame on its own, records the shared box, and a frame inflates only when read (the last 4 stay); a crop that is the whole frame is not copied.

A format-3 cache is rewritten from its own frames without the sheet decoder, and a pet's older caches are removed. Measured with such a pet (compiled, fresh session): idle 121 → 97 MB, start peak 146 → 122 MB (94 / 118 without a pet); the first start after a sheet change 228 → 188 MB.

### Fixed, daemon and solo terminal

creating the native engine converted every tool's zod arguments to JSON Schema, once for the main agent and again for sub-agents, before any turn. A tool's spec is now built the first time a turn lists it and is shared by both toolsets (`withLazySpecs` and `toSpec` in `packages/engine-native/src/engine.ts`).

Startup marks (RSS at each phase of the fresh-HOME solo prompt) put the engine's creation at 15 MB of the daemon's 31 MB start; the prompt went 149 → 144 MB RSS (footprint 89 → 84, peak 107 → 101; 2026-11-02).

The same marks put evaluating the daemon's import graph at 41 MB (zod 5.5 MB of footprint, then about 0.1 MB per module, spread across the protocol's 148 modules) and the first frames at about 30 MB.

### Fixed, solo terminal

zod compiled a validator with `new Function` for each object schema it parsed. It now runs `jitless` (`packages/protocol/src/zod-config.ts`, imported first by the protocol and the daemon): the fresh-HOME prompt (`tmux` 160 by 45, 12 s) 152 → 149 MB RSS and footprint 91 → 89 MB in three alternating pairs, with client and daemon CPU while an 18 KB reply streams inside the range of three pairs of `scripts/perf-real.ts` (2026-11-02).

Where the rest is, same build: the runtime with nothing evaluated 25 MB RSS (9 MB footprint); evaluating protocol (zod 7 MB of it), store, engine, daemon and terminal 82 MB (52); the prompt 149 MB (89), its footprint peaking at 107 MB within the first 340 ms of startup work and the RSS staying near that peak.

The live JS heap at the prompt is 30 MB (code 8.5, module records 6.1, closures 2.3, 181 prepared SQLite statements 1.3). Tried, no gain on RSS: caching the validated settings (CPU only), discarding old code blocks (`useEagerCodeBlockJettisonTiming`, `forceCodeBlockToJettisonDueToOldAge`: footprint 82 to 85 MB, RSS unchanged), heap growth factors and sizes, no concurrent GC.

Every JIT tier off but `useJIT` on: 137 MB, every function in the interpreter. `BUN_JSC_useJIT=0` for the whole solo process: 122 MB (footprint 54), but the daemon used about four times the CPU while a reply streamed (1.9 → 7.4 s) and 6.5 s instead of 0.05 s in the 10 s after it, so it is not the default.

`PERF_CLIENT_ENV` gives `scripts/perf-real.ts` a terminal's JSC options as `PERF_DAEMON_ENV` does the daemon's.

### Superseded, client

with `BUN_JSC_useJIT=0` the whole client settles at 46 / 73 MB instead of 63 / 104 (and the daemon at 78 / 83), with frames still under 7 ms p95 on an empty session. JSC options are read from the environment before any code runs; `bun build --compile-exec-argv` takes Bun flags, not JSC options, and `--smol` changed nothing.

Using it would need a launcher that re-executes the binary, which doubles the process count and startup, so it stays a user's choice (`BUN_JSC_useDFGJIT=0 BUN_JSC_useFTLJIT=0 mendcode` saves about 25 MB). `bun scripts/perf.ts --exec-argv --smol` and `scripts/build.ts --exec-argv` exist to measure such flags.

### Fixed, client

every streamed delta laid out the growing answer twice inside the event handler, only to tell the scroll position how much the transcript grew, which nothing uses while the reader follows the bottom. A delta now costs a follower no layout; the next frame lays the block out once for all the deltas it covers.

The real CLI in a pseudo-terminal, 120 by 40, one 18 KB reply (median of five alternating pairs against the build before, 2026-11-02): client CPU 5.5 to 4.2 s, 60 s at rest after it 3.1 to 2.5 s (the range overlaps), probe stream frame p95 3.9 to 3.2 ms at 0 messages and 5.4 to 5.1 at 10,000.

A reader scrolled up still measures every delta.

### Fixed, client

the pinned prompt row (the newest prompt, shown under the top bar once it scrolled out of view) collapsed whitespace and cut the whole prompt text on every frame; a pasted log of some kilobytes made that the largest cost of each frame of the answer under it.

It is built once per prompt text and width.

### Tried, no gain

one collection in the client after 10 s without a frame. Client footprint 60 s after a reply went from 31.3 to 29.4 MB, inside the range of five runs of the build without it (28.9 to 32.6 MB); RSS moved between 43 and 91 MB in either build.

Not kept.

### Tried, no gain

drawing a streaming reply four times a second while the terminal reports (DEC 1004) that it lost focus, with an immediate frame when focus returns. Frames and bytes written fell by 82 % (574 to 101 frames, 4.2 to 0.7 MB), but the client CPU did not follow (about 5 s in both): most of it is handling the 2,250 deltas, not drawing, and the daemon used about 65 % more CPU in that case, because a client that is not busy drawing takes each delta as it arrives instead of in batches.

Net CPU was the same or worse, so it was not kept; the saving would be on the terminal's side only.

### Audit, start-up of the real CLI against a running daemon (instrumented build, cold launches in a pseudo-terminal, 120 by 40, median of 8, load 3 to 4)

about 145 ms to the first frame and 8 ms more until a typed key shows. Roughly 90 ms of that is two runtime starts (the terminal restarts itself once without the DFG and FTL tiers, see "JIT tiers"); then the terminal's own modules load while the process connects (the connection waits for the module evaluation on the same thread, about 23 ms for both), the app is created (5 ms), `app.start` runs (3 ms) and the first frame is drawn (8 ms).

Nothing before the first frame is waiting on work that could move behind it without changing what is drawn: the daemon round trips take under 1 ms each once connected (`--pure` adds a `daemon.info` round trip of about 75 ms to a launch, which is why `perf-real.ts --no-pure` is the realistic start).

Left as it is.

### Fixed, `/restart` (2026-12-07)

Measured end to end in a pseudo-terminal of 200 by 55 against a daemon of its own: a session of 400 turns (reasoning, three shell
calls with output and a markdown answer each), the session list and the right panel on, five footer and panel extensions; three
restarts per run, five alternating runs per build (`dist/probe/restart-probe.ts`, not committed). Medians, base → change:

| | base | change |
|---|---:|---:|
| Enter to the screen painted with the history (long session, extensions) | 220 ms | 146 ms |
| Enter to a typed key shown (long session, extensions) | 256 ms | 208 ms |
| Enter to the screen painted (600 plain messages, default profile) | 179 ms | 124 ms |
| Enter to a typed key shown (600 plain messages) | 201 ms | 154 ms |
| Terminal CPU for the restart (long session) | 315 ms | 263 ms |

Where the time went, and what changed:

- The new process restarted itself a second time. `forgetLeanJit` drops the lean JIT options from the environment, so the
  process `/restart` started found none and ran the lean `execve` again (about 70 ms: a second runtime start). The options are
  now kept and passed with the restart (`startedLean`, apps/cli/src/main.ts).
- Enter on a slash command built the slash menu again at each read: the key's handler, the menu's own keys and the frame ask for
  it at different sizes, and one build sorts and matches the whole catalog (about 17 ms each without the DFG tier). The menu of a
  bare command word is now built once while nothing it reads changes (`apps/cli/src/ui/app/slash-menu.ts`); Enter to the old
  process handing over went from 41 to 20 ms (median, long session).
- The chat's opening window is asked for as soon as the session is known (main.ts `openingWindow`), so the daemon reads it while
  the app is built instead of after.
- The first frame waits for that window (at most `FIRST_FRAME_HOLD_MS`, 400 ms): a redraw asked for earlier (an extension
  loading, the sidebar's cards) could draw the chrome around an empty chat over the previous process's frame, a blank flash
  that depended on which answer came first. Once the window is applied the frame goes out at once, not a frame's wait later.
- The window title stays through the handover: the old process no longer pops it (the shell's title showed in the tab for the
  length of the restart) and the new one does not push another.
- Two `Intl.DateTimeFormat` objects made at load (view/time.ts, view/usage-limit.ts) set up ICU's date data at every start, a few
  ms before the first frame; the clock and the day are written by hand, with the same text.

Left: the runtime start itself (about 50 ms) and the terminal's modules (about 40 ms) are the floor of any `execve`; the first
frame lays out the window's 400 blocks (about 20 ms without the DFG tier), which the scrollbar needs.

### Fixed, `/restart` into a new build (2026-12-07)

The path the first fix did not cover: a build installed under an open terminal, then `/restart`. The terminal starts the new
binary, which finds the older daemon, stops it (idle, nobody else attached) and starts its own. Measured in a pseudo-terminal of
160 by 45 against a separate daemon (`--process daemon`), a session of 400 messages, the binary replaced at its path the way an
install does and `/restart` typed once "New build installed" showed; three restarts per run, compiled builds
(`dist/probe/restart-nb.ts`, not committed). Milliseconds from Enter, medians:

| | base | change |
|---|---:|---:|
| old daemon gone (its lock released) | 1,195 | 197 |
| new daemon listening | 1,373 | 363 |
| new process enters the screen | 1,525 | 513 |
| Enter to a typed key shown | 1,589 | 578 |
| same build, Enter to a typed key shown | 257 | 261 |

Where the time went, and what changed:

- About a second was macOS checking an executable it had never run at that path (the first run of a freshly copied binary takes
  1.05 s, the second 0.06 s; copying it elsewhere first does not help, the path counts). The terminal now runs the new binary once
  with `--version`, in the background, when it notices the install (relaunch.ts `warmBinary`), so `/restart` finds it checked.
- The new daemon started only after the old one had removed its socket, and the client gave that wait 3 s: an old daemon that
  took longer to stop met a new one that failed on the data directory's lock, waited, was started again without the lean JIT
  options, and after 5 s the start was retried with "the daemon is slow to start; still waiting…" written to stderr, over the
  previous frame, in the prompt row. Now the new daemon is started at once with `--after-pid <old>`: it loads while the old one
  stops and opens the store the moment the lock is let go (packages/program/src/handover.ts); the client counts only a daemon that
  is not the old one, and the old one's stop does not count against the new one's start (at most 30 s).
- A wait the start still reports goes on the last row of the frame, dimmed, with the cursor put back (connect-patiently.ts
  `startNoteWriter`); an error after it leaves the alternate screen first, so it is read on the shell's screen.
- The old process drew one last frame before handing over: the slash menu closed and "switching to the new build…" over the
  prompt. Before, the menu stayed drawn over the chat until the new process painted.
- The same lock fight without a restart: a terminal opened while the previous daemon was stopping (or frozen mid-exit by the
  computer's sleep) failed after 5 s with "the daemon exited with code 1". A start that loses the lock to a daemon that neither
  answers nor lets go now waits for it (at most 30 s, said once on screen) and starts again with the same environment; a
  daemon whose start throws writes why to `logs/daemon-start-failure.txt`, and the error quotes it.
- A restart into a new build kept the screen like a plain restart does (`keepFrame`) instead of clearing it and pushing the
  window title once more.

Left: about 165 ms from the lock released to the new daemon listening (opening the store and starting the daemon's services),
and about 150 ms from there to the new terminal entering the screen (its handshake and the chat's window), measured on a small
data directory; a large one adds the store's open time to the first part.

### Fixed, `/restart` while the chat answers (2026-12-11)

Measured in a pseudo-terminal of 120 by 40, faux engine, a session of 400 messages, a separate daemon, the binary replaced at its
path the way an install does and `/restart` typed once "New build installed" showed; per-phase marks written by a traced build
(`dist/probe/restart.ts`, not committed). Milliseconds from Enter to the new process's first frame, medians of 3 alternating runs:

| | base | change |
|---|---:|---:|
| the chat answering (a 6 s tool running) | 5,871 | 164 |
| same build, daemon kept | 202 | 188 |
| new build, idle daemon replaced | 382 | 327 |

Where the time went, and what changed:

- `/restart` waited for the chat's running answer, however long, though the answer runs in the daemon. It now goes at once unless
  this terminal hosts the daemon (solo), where the answer would end with the process (apps/cli/src/ui/app/daemon.ts `whenIdle`).
  The new process opens the chat with the answer still streaming.
- The chat reopened at its bottom. The old process hands the row the reader was on (relaunch.ts `RELAUNCH_VIEW_ENV`), and the new
  one places it before its first frame, reading the pages back to it when it is older than the opening window.
- A new build that could not start left no terminal (the process had already been replaced). The build is now run once with
  `--version` before anything is torn down (the run that warms macOS's check, relaunch.ts `createBuildCheck`); one that fails
  is refused with a notice and the terminal keeps running.

Where the rest goes (new build, idle daemon): old process 15 ms, `execve` and runtime start 15 ms, the terminal's start-up up to
the connection 70 ms, the daemon replaced 110-280 ms (daemon side), session and app 30 ms, the first frame 25-50 ms after raw
mode. Weight: binary bytes equal; perf-attrib shows no rise in JS objects at the prompt (+33 objects, +3 KB heap).

### Fixed, solo terminal

start-up garbage. A fresh prompt held 41 MB of JS heap of which 24 survived a full collection, and nothing collected it, because the daemon's idle collection only followed a finished turn and the screen's every eighth frame.

Its footprint stayed at 87 MB for good; the pages freed after the start peak (104 MB) stayed in RSS as reclaimable memory (22 MB, `footprint PID`). Three changes: the daemon collects once 10 s after start (`STARTUP_GC_MS`, `packages/daemon/src/idle-gc.ts`), the solo terminal collects once (about 5 ms) between hosting the daemon and building its screen (`apps/cli/src/solo.ts`), and the screen collects every second frame during its first 24 (`STARTUP_FRAMES`, `apps/cli/src/ui/memory-governor.ts`; an explicit `MENDCODE_GC_FRAMES` keeps its own cadence).

A plain `mendcode` no longer evaluates the subcommand parsers (`automation.ts` and what it reaches, about 300 KB of source). The prompt in a pseudo-terminal, clean HOME, 12 s, three launches each, alternating: 148 → 136 MB RSS, footprint 88 → 72, peak 105 → 93 (pi measured the same way: 131 MB RSS, 79 footprint, 94 peak).

`scripts/perf-real.ts` (two processes, an 18 KB reply): first frame, keystroke p95 and client and daemon CPU inside the range of two pairs (2026-11-03).

### Tried, no gain

JSC heap sizing (`BUN_JSC_forceRAMSize` 256 and 512 MB; `largeHeapSize` 4 to 16 MB lowered the prompt 3 to 4 MB alone and nothing on top of the collections above), a second collection before the daemon starts, and `useConcurrentJIT=0` (1 to 2 MB).

Each 300 KB of source not evaluated at start is worth about 1 MB of footprint, so lazy-loading the daemon's rarely used subsystems (about 600 KB) is worth a few MB at most.

### Fixed, daemon and solo terminal

a turn's garbage. Measured the way a user runs it: logged in, a clean HOME with only the login copied, the prompt in a pseudo-terminal (160 by 45), one read-only question on gpt-6-luna, memory at the prompt (12 s), right after the reply and 30 s later.

A first turn took a solo terminal from 145 to about 200 MB RSS (footprint 74 → 81). Five causes, five changes: - The settings were read over a thousand times between start and the end of a first turn, each read parsing the stored
  JSON, validating every key with zod and reading `acp-agents.json`: bursts of about 45 MB of heap capacity at the prompt
  and at the end of the turn.

`store.settings.get` and the ACP file keep their validated view until the stored text changes
  (`packages/store/src/store.ts`, `acp-settings.ts`); the row is still read on every call. After a turn: 200 → 160 MB RSS. - Bun hands each chunk of a fetch body in a 256 KB buffer of its own, freed only by a collection: the 70 deltas of a short
  answer held about 32 MB.

`sseData` releases each read buffer once it is decoded (`chunk-buffers.ts`, only buffers of
  at least 64 KB that the chunk fills less than a quarter of; a caller's own bytes are never touched). A headless daemon
  after one turn: 163 → 148 MB RSS. - The first turn converted the 81 schemas of the main toolset with zod (about 7 MB of short-lived allocations in 18 ms, the
  turn's largest burst).

The daemon now builds them before the first turn, eight at a time with a young collection between
  (`warm` on the engine port, run by the start-up collection in `idle-gc.ts`). Built in one go at start instead, the prompt
  rose 6 MB and the turn fell 3: that was not kept. - An idle moment pushed the start-up collection from 10 s to the 30 s idle wait; it no longer does. - The idle and start-up collections, and the screen's start-up frame collections, call `Bun.shrink()` after `Bun.gc(true)`,
  which hands the freed pages back (`collectAndRelease`).

Footprint at the prompt 72 → 65 MB, after a turn 77 → 68. Three alternating launches per tier, medians, against pi measured the same way (2026-11-03): balanced 136 / 64 MB (RSS / footprint) at the prompt, 145 / 66 after the reply; minimalist 135 / 64 and 145 / 68; full 137 / 65 and 148 / 67; pi 133 / 81 and 141 / 88.

### Fixed, solo terminal

the DFG tier. A terminal that hosts the daemon now restarts with the terminal's own JIT profile (no DFG, no FTL; `leanClientEnv`, apps/cli/src/launcher.ts). The one hot loop of the daemon that needed DFG is scanning files for the code graph (this repository, 3,288 files: 1.7 s with it, 2.3 s without).

Large repositories (2026-12-11): the code graph's walk skips worktrees and second clones and keeps the newest files past its cap instead of refusing the folder ([code graph](code-graph.md#cap)). A/B on a synthetic 20,000-file repository, one build each, base then candidate: JS heap 346 / 341 MB, cache 57.02 / 57.02 MB, first build 39 / 35 s, refresh 0.67 / 0.47 s; RSS is the same (891 / 892 MB) and moves by hundreds of MB between runs with macOS reclaim. The index gate no longer walks a folder when a session opens there.

A refresh with at least 256 files to scan now scans them in a process of its own, the binary with `__codegraph-scan` under the user's environment, every tier on (`packages/codegraph/src/scan-host.ts`); its records come back one line per file, in order, and a host that cannot start or dies leaves the files left to the daemon.

Indexing this repository from a process without DFG: 2.6 s scanning in it, 1.8 s with the host (1.9 s before, with DFG), and the indexing process ends about 50 MB lower. Logged in, balanced, three alternating launches: 135 → 130 MB RSS at the prompt, 145 → 138 after the reply (pi: 133 and 141), footprint and turn CPU the same.

`perf.ts --mode solo`: idle 6 MB lower, after scrolling and streaming 12 to 38 MB lower, stream frames p95 4.5 / 6.2 / 6.3 → 5.1 / 6.8 / 6.8 ms (0 / 1,000 / 10,000 messages), first frame the same.

### Fixed, solo terminal

idle CPU. Counting every timer that fired in an idle minute (a `--preload` that wraps `setTimeout` and `setInterval`) left four: the hand-off check every 5 s, the relaunch check every 20 s, the quota schedule and the mflow heartbeat every 30 s.

The hand-off check asked the hosted daemon for its full `daemon.status` (settings, loops, jobs, keep-alive) only to learn whether another client was attached; it now reads the daemon's client count first (`clients()`, apps/cli/src/main.ts) and asks for the status only then.

CPU in the second 30 s at rest: 0.09 → 0.04 s (two pairs, with `MENDCODE_PROCESS=solo` as the bound: 0.04 to 0.05 s); pi: 0.

### Measured, solo terminal

CPU of a turn. The same question takes 1.1 to 1.5 s of CPU against pi's 0.2 s, with about as many frames (136 against 144, counted by their synchronized-output marks) and as many bytes written (66 to 81 KB against 64 to 72).

Per thread (`ps -M`), about 1 s is the main thread and 0.3 s three runtime threads. A profile of the compiled binary (`BUN_OPTIONS=--cpu-prof`) puts about a third of the main thread in `render`, spread over a dozen pieces of about 1 % each (footer, sidebar, comments, transcript lines, encoding, the frame collections): each frame rebuilds every row, about 7 ms where pi's differential renderer spends about 1.

Young collections in the frame governor instead of full ones (one full in four) did not lower it (1.17 to 1.31 s against 1.14 to 1.28) and left 1 to 4 MB more after the reply: not kept.

### Tried, not kept

`BUN_JSC_libpasScavengeContinuously=1` lowers the prompt to 130 MB and 65 footprint but keeps a core busy at rest. `Bun.shrink()` after every collection of a turn gains 1 MB more for about a third more CPU during the turn.

`--smol` and `Malloc=1` changed nothing or made it worse.

### Measured, memory per extra terminal (`perf-real.ts --scenario clients`, real CLI, each terminal in its own project and session, empty sessions, median of five runs)

1, 2, 4 and 8 terminals hold 30, 60, 120 and 232 MB of footprint (464 MB of RSS at 8), about 29 MB of footprint and 58 MB of RSS each; the one daemon goes from 73 to 78 MB of footprint, about 0.7 MB per terminal.

### Measured, memory of a worktree listing and size scan (94 worktrees, daemon in-process, medians of three alternating runs)

a piped child costs Bun about half a megabyte of native buffer until a collection, so the scan's hundreds of `git` and `du` children took the daemon from 157 to 263 MB of RSS (footprint 113 to 154 MB) and left 98 MB of footprint 20 s later.

`captureOutput` (`project-git.ts`) sends their output through a temporary file instead: peak 163 MB of RSS, 110 of footprint, 85 MB after, the heap back to its idle size.

### Measured, memory of the paths a turn exercises (`captureOutput`, `packages/tools/src/capture-output.ts`; fresh process, 50 rounds of each path after one warm-up round, medians of three alternating runs, base `80cff3cd`)

every piped child (`Bun.spawn` or `node:child_process`) leaves about 0.2 MB of native buffer the system does not take back, so the children of the turn's own queries now write to a private (0600) temporary file instead: `git` of the changes report (`changes.query`, asked after every turn), `git status` (`git.status`), `git ls-files` of the file index and `gh` of the PR watch, and `rg` of the `grep` tool.

Daemon paths (changes, status and a file search per round, 7 children): peak footprint 81 to 70 MB, resident growth +50 to +15 MB; the `grep` tool (50 calls): resident growth +4.9 to +0.5 MB; CPU and time per call unchanged (a file costs 0.4 ms more than a pipe per child).

Not moved, with the reason: background tasks keep their pipes (the `shell` tool moved, see the next bullet); the file search (`files.query`) stops `rg` at its line limit at once, which a file read at the end cannot (24 ms became 85 ms per keystroke); long-lived engine, MCP, LSP and PTY children stay on pipes.

Rare paths (user git actions, `gh` from the UI, loops, workflows, snapshots at undo) keep their pipes. `perf-attrib` on the faux session (two runs of three rounds, solo): footprint after the reply 78.5 to 77.2 and 78.4 to 77.1 MB, peak 87.8 to 87.3, CPU after the reply 6365 to 6339 and 6407 to 6301 ms, binary and disk bytes identical; it flags `tui.after.heap.objects` (+1273, +1376 on 263,000), but the base's own three runs span 261,757 to 263,625 and the candidate's 262,954 to 263,435, so the rise is the spread of the base's medians, not code kept.

### Measured, memory of the `shell` tool (`packages/tools/src/tools/shell.ts`; fresh process, 100 calls after five warm-up rounds, each round one `echo hi; echo err 1>&2` and one command printing 200 KB, medians of three alternating runs, base `7ef7fcc0`)

its child writes stdout and stderr to two private (0600) temporary files, unlinked right after the spawn, instead of two pipes; `followFile` (`capture-output.ts`) reads the new bytes of each on the same 10 ms poll `captureOutput` uses, so the output still arrives while the command runs and the two streams stay apart, and the files are read to their end when the child exits (the 150 ms wait for pipes a background process kept open is gone).

Resident growth over the 100 calls +21.3 to +10.0 MB, peak footprint 83.7 to 70.0 MB, time per call 7.45 to 7.96 ms (the `echo` command alone: growth +10.2 to +3.6 MB, 1.41 to 1.52 ms).

Files have no backpressure, so a command that writes more than 256 MB to one stream is stopped (a runaway `yes` would otherwise fill the temporary directory until its timeout). Interactive PTY sessions and background tasks are unchanged.

### Fixed, daemon and solo terminal: a long chat with many pictures

the daemon kept the last 1,000 replies for retried commands, and a terminal that hosts it reads every picture in 96 KB chunks (about 128 KB of base64 per reply) and history in pages up to 256 KB: hundreds of those stayed for the rest of the session. Replies over 16 KB are now kept within 1 MiB of their own (`createRecentReplies` in `packages/daemon/src/daemon.ts`), so they never push out the answer of a command that changed something, and a reply is encoded once instead of twice. The terminal kept 32 pictures drawn at their cells' size whatever their size (about 2.5 MB each with Retina cells); it now keeps a screen of pixels and two of the largest pictures (`apps/cli/src/ui/app/image-cards.ts`), so pictures on screen are never decoded again and those far away are.

Measured on a seeded solo session of 5,000 messages, a long tool output per turn and 150 distinct 1440x900 PNG screenshots, Ghostty's kitty protocol, 16x34 cells, reading 300 pages up at 120 ms a page (13 pictures drawn), then back down and streaming 600 deltas with a frame each (from source, medians of 3 alternating rounds, before / after): footprint at the end 202 / 154 MB, JS heap 123 / 60 MB, RSS 547 / 511 MB, CPU per delta 3.85 / 3.86 ms at the bottom and 4.40 / 4.26 ms after reading back, stream frame p95 10.4 / 9.7 ms. A 2-message session costs the same per delta (3.97 ms), so streaming does not grow with the history. `bun scripts/perf.ts --mode solo --messages 0` on the compiled builds (5 alternating rounds) is unchanged, as is the binary (73,275,488 bytes).

### Fixed, daemon: a session that runs for hours

A soak in one process (`startDaemon` with the native engine on a scripted provider, one session, every turn a tool call and a streamed
answer, compaction at 8,000 tokens so the history stays bounded as a real long session's does) showed the JS heap, object counts, open
files and child processes flat over 4,000 turns (also with 10 or 30 sessions, the `shell` tool, a sub-agent per turn, and 3,000 clients
connecting and leaving), but the CPU of a turn rising with the number of turns: work at each turn read every turn of the session.

- The handoff check before a turn (`unseen`, `packages/daemon/src/portable-context.ts`) read the whole turn list twice per turn; it now reads
  only the turns after the one the engine saw (`turns.after`). The title check after a turn (`session-metadata.ts`) counts in SQL and reads
  the last 15 turns only when a title is due (`turns.answeredCount`, `turns.answeredLast`).
- A compaction rewrote the history marks of every turn of the session and copied each into its forks (`dropMarks`); it now touches only the
  turns that still hold a mark, those since the previous compaction.
- The file-snapshot pruning at each turn start (`pruneFiles`, `pruneCalls` in `packages/store/src/turns.ts`) scanned every turn of the session
  for undone ones and built a temporary index of the whole turn list; it now looks up each kept row's turn by key.
- `global_events` kept every daemon-wide event for ever although only the settings history and the newest gseq are read back: a workflow's
  updates (2.5 to 10 KB each) and quota snapshots grew one data folder by 226 MB in ten weeks. Each event is now kept until the next one;
  rows older builds left are removed in idle batches of 500 (`pruneGlobalEvents`).

Before / after (medians of 3 alternating rounds, from source, base `da48e809`): store work of a turn in a session that edits a file every turn
0.66 / 0.45 ms at 100 turns, 1.60 / 0.46 ms at 2,000, 3.21 / 0.56 ms at 5,000; handoff checks of a turn 3.73 / 0.05 ms at 2,000 turns and
9.85 / 0.05 ms at 5,000; title check 1.87 / 0.65 ms and 4.82 / 1.57 ms; a compaction 11.1 / 0.93 ms and 27.7 / 1.42 ms. The whole soak,
CPU of a turn between turns 1,500 and 2,000: 15.1 / 11.0 ms. 20,000 workflow updates: data folder 54.3 / 2.2 MB (the empty store is
2.2 MB). `perf-attrib` on the compiled builds (3 rounds): nothing rose; footprint at ready 58.0 / 57.3 MB, after a reply 59.5 / 59.3 MB,
disk per session 2,095 / 2,097 B, binary unchanged (73,275,488 bytes). The daemon and a terminal sitting idle used 0.35 % CPU together
over 60 s, mostly start-up work finishing; nothing polls.

### Measured, solo terminal: long and long-running sessions (2026-12-04)

A terminal that follows a chat at its bottom holds a bounded transcript: back within a screen of the bottom, and at every turn's end
while following, `release` (`apps/cli/src/view/transcript.ts`, since 5b929cbd5) lets go of everything above the newest 600 blocks
once more than 1,000 are loaded, and the laid-out rows of at most `ROWS_CACHE_BLOCKS` (600) blocks stay. Measured with a probe
that hosts the daemon (as `perf-client.ts --solo` does) and streams events into the app with a frame after every few, from source,
120x40:

- 4,000 synthetic turns (a prompt, 12 reasoning deltas, three 120-line shell outputs, a 40-delta answer with code, a usage record),
  sampled every 500: JS heap 45.5, 46.6, 46.8, 46.4, 48.9, 49.4, 48.5, 44.6 MB; footprint 151 to 135 MB; CPU per turn 37 to 39 ms
  from turn 1,000 on. Loaded blocks stay between 600 and 1,000.
- A real two-hour Claude Code session (31,461 events: 7,706 tool calls, 4,105 reasoning items, 162 pictures, 80 compactions)
  replayed three times in a row as live events: JS heap 42 to 66 MB and footprint 136 to 139 MB the whole way, the same after the
  third pass as after the first. The resident size climbs slowly while the footprint does not (pages the allocator freed and the
  system has not taken back); judge by the footprint.
- Reading far up is what holds memory: paging to the top of a 1,500-turn session (10,500 blocks) holds about 7 KB of heap per
  block (105 MB of heap), mostly the text of the blocks; back at the bottom it is released (38 MB of heap after the next frames).
  Dropping the newest blocks while the reader stays far up would need the paging protocol to fetch newer pages again on the way
  down, with live events held meanwhile; not done.

### Fixed, client: the sub-agent list on every frame

the Agents strip asks the transcript for its sub-agents on every frame (`sessionChildren`), and `agentThreads` filtered every
shown block to find them, so each key and redraw cost more the further the reader had paged back (the largest single function of
a typed key at the top of a 10,500-block transcript, about 20% of its samples). The calls are now kept by the transcript's
`revision`. Per call, 6,000 blocks, the terminal's JIT settings (no DFG/FTL), 3 alternating rounds: 81 / 0.07 us; full JIT,
5 rounds: 15.4 / 0.1 us at 6,000 blocks and 3.6 / 0.07 us at 1,000. A typed key at the top of 5,600 loaded blocks (5 alternating
rounds, medians): p50 1.27 / 1.21 ms, p95 4.06 / 3.25 ms (the machine was shared, so the spread is wide). Following a live chat
for 1,500 synthetic turns (3 alternating rounds): JS heap 47.2 / 47.5 MB, CPU per turn 38.4 / 39.1 ms, footprint 131 / 137 MB,
all within the spread of the runs (footprint 127 to 184 MB).

### Fixed, solo terminal: CPU while an answer streams (2026-12-05)

A live solo terminal used 35 to 47% of a core while a long Claude session streamed. Measured with a probe that hosts the daemon
in-process on the faux engine, seeds a session with 60 tool calls (so the galaxy has nodes), and streams 600 answer deltas at 60 a
second into the real app and screen; `--panels` turns on the session list, the right sidebar and its orbit, clock and activity
widgets on the full tier. Where a frame went (wall time per part): the screen encoding every row, the running block laid out three
times (`totalLines`, `viewport`, the block count), `panelSession` rebuilt for every delta, `renderOrbit`, the footer pack and the top
bar, and an `Intl.Segmenter` built per frame. Changes:

- the running block's rows are kept for one synchronous pass (`transcript.ts` `keepLive`); `toolsRevision` moves with everything but
  answer and reasoning text, and keys the galaxy's snapshot and the sub-agent list; `blockIndex` replaces a `findIndex` per frame;
- the galaxy, footer, top bar and clock are rebuilt only when their inputs change (`frame-memo.ts` `keepLast`);
- the screen skips encoding a row whose spans equal what it encoded last time (`sameSpans`), invalidated with `previous`, the theme or
  the link setting;
- `pacedFrames` folds every request made while a frame waits into it, and stretches the gap to six times the recent frame cost, at
  most `FRAME_GAP_MAX_MS` (50 ms), so a costly screen gets 20 to 30 frames a second instead of more CPU;
- settled markdown is memoized from 240 characters (was 1,200).

Base b3dc9f614 against the change, 5 alternating rounds, medians [range], from source with `nice -n 10`:

| | bottom 200x50 base | change | panels 260x70 base | change |
|---|---|---|---|---|
| CPU while streaming | 45.0% [43-48] | 37.1% [30-42] | 56.1% [55-57] | 46.1% [45-47] |
| CPU per delta | 7.58 ms | 6.26 ms | 9.45 ms | 7.77 ms |
| frames in 10 s | 292 | 280 | 291 | 231 |
| render per frame | 6.29 ms | 4.00 ms | 9.29 ms | 7.47 ms |
| frame p95 | 15.2 ms | 11.7 ms | 14.1 ms | 12.5 ms |
| bytes per second | 312 KB | 310 KB | 607 KB | 582 KB |
| CPU at rest (10 s) | 0.40% | 0.36% | 2.58% | 2.35% |
| RSS | 255 MB | 251 MB | 277 MB | 277 MB |
| footprint | 126 [119-134] | 127 [124-130] | 126 [119-139] | 132 [127-139] |
| start-up | 310 ms | 309 ms | 310 ms | 309 ms |

Bytes per frame rise with panels (21 to 25 KB) because fewer frames carry the same changes; bytes per second fall. About half of
what is left is outside drawing: in the app process each applied delta triggers a JSC eden collection (about 1 ms; a bare script
applying the same events collects 20 times less, and an `fs.watch` alone does not reproduce it), plus the memory governor's full
collection every eighth frame (`MENDCODE_GC_FRAMES=0` saves about 5 points of CPU and holds 40 MB more RSS). Neither was changed.

### Fixed, solo terminal: typed keys that froze for a moment (2026-12-05)

In solo mode the daemon shares the terminal's thread, so any synchronous piece of daemon work delays the echo of a key. Measured
with a probe that hosts the daemon in-process on a copy of a large real store (900 MB), drives the real app and screen with a key
every 60 ms (a clear of the prompt every 40 keys), and times each key from input to the frame that drew it, beside a 1 ms
event-loop lag probe and every `Bun.gc` call. What held the thread:

- packing a long context (`compact()` in `packages/engine-native/src/engine.ts`): the whole history read, hashed, rendered as a
  transcript and run through `redactSecrets` in one go, about 900 ms on a 5.5 MB history (the redaction alone about 625 ms). The
  arcade froze for that long;
- the memory governor's full collection every eighth frame: 10 to 60 ms on a heap that is the daemon's too;
- `pacedFrames` holding every frame at least 16 ms, a key's echo included;
- the idle steps that prune and seal old history in one pass (the first `sealSettledTurns(50)` about 70 ms; `pruneGlobalEvents(500)`
  up to 20 ms a call), and folding stored deltas 100 at a time;
- copying hub chats: a page of up to 2,000 events, 6.5 ms at the median and 25 ms at most, back to back;
- the session list's periodic refresh, whose daemon handlers take 75 to 100 ms on a large store.

Changes: packing reads the history (`engineMessages.loadSliced`), hashes it (`historyFingerprint`, equal to `fingerprint`) and redacts
the transcript (`redactSecretsSliced`, pieces of 32 KB cut at a line and never inside a PEM block) in slices of at most 8 ms with a
`setImmediate` between them; a key's frame goes out at once and frames within 50 ms of a key wait at most 8 ms; a collection due
while keys arrive becomes an asynchronous request and the full one runs once the keys rest 400 ms, or after three skipped ones;
the idle steps do one small piece at a time (5 turns, 100 events, 20 deltas) and wait while keys arrive (`hosting.ts` `typing`);
a sync round yields to the keys before it saves a page; the sidebar's refresh waits for the keys to rest. The sync round and the
idle steps are now labelled in the loop watch, so a stall line names them.

Base 5053c3db4 against the change, solo, from source with `nice -n 10`, 400 keys a run, 3 alternating rounds (ranges):

| | base | change |
|---|---|---|
| key to frame, typing at rest, p50 / p95 | 19.7-24.7 / 29.7-33.3 ms | 7.5-9.8 / 12.4-14.4 ms |
| key to frame, typing at rest, max | 76-137 ms | 85-113 ms |
| loop stalls over 16 ms, typing at rest | 13-22 | 3-6 |
| full collections in a run | 12-23 | 3-6 |
| key to frame while pruning 130,000 events, p50 / p95 | 24.3-24.6 / 46.5-49.9 ms | 8.5-9.2 / 12.1-13.1 ms |
| loop stalls over 16 ms while pruning | 86-92 | 4-7 |
| that prune, start to end | 72 s | 110 s |
| key to frame while a history page loads, p50 / p95 | 21.4-24.7 / 29.1-32.1 ms | 6.8-9.7 / 12.0-13.9 ms |
| longest stall while packing a 5.5 MB / 3.6 MB history | 890 / 730 ms | 19 / 19 ms |
| packing time, 5.5 MB / 3.6 MB | 1140 / 955 ms | 1190 / 1000 ms |
| RSS after the run | 314-324 MB | 311-329 MB |
| CPU over a typing run | 6.5-10.4 s | 7.5-10.1 s |
| ready (solo host) | 974-1553 ms | 961-1266 ms |

`scripts/perf.ts --source --mode solo --messages 1000`, alternating: RSS after scrolling and streaming 265-272 / 272-275 MB, first
frame 437-445 / 429-446 ms, stream frame p95 6.5-7.0 / 2.0-2.1 ms. The change draws about 7% more frames while typing (each key gets
its own) and the prune takes longer because it yields to the keys. The longest key is still about 100 ms: daemon command handlers
on a large store (the session list, the bot list) run in one piece; they are next.

### Fixed, solo terminal: CPU of a turn (2026-12-10)

A first turn of the weigh-in question (`real.ts`: the prompt typed key by key on the home, a read of one file, a short answer)
cost about 1 s of CPU against pi's 0.16 s. Profiled with `BUN_OPTIONS=--cpu-prof` on a build that keeps function names, the
turn's main-thread samples were: drawing about 280 ms (the home's logo measured again on every key, about 40 ms), the daemon's
command handler about 110 ms, the engine and the session actor about 120 ms; the memory governor's full collections run on the
collector's threads besides.

- The handler was one function of 280 KB of source. With the terminal's lean JIT settings it stays in the interpreter, and the
  runtime throws away an interpreted function's compiled form a few seconds after compiling it, at the next full collection: the
  first command after a pause (`draft.set` at Enter, `background.list` at the end of the turn, `daemon.status`) compiled the whole
  handler again, about 40 ms each time (logged per command; `BUN_JSC_forceCodeBlockToJettisonDueToOldAge=1` makes every command
  pay it). It is now thirteen functions of about 20 KB (`commands1` to `commands13` in `packages/daemon/src/daemon.ts`), and a
  command goes to the one whose source holds its `case` (`command-routes.ts`), so it pays for 20 KB.
- The home's identities are built once per look, density and width (`logoArt` in `apps/cli/src/view/home.ts`).
- Tried, no gain: every JIT tier (`MENDCODE_JIT=1`, 1.13 s against 1.01, 11 MB more after the turn) and the DFG tier without the
  raised thresholds (1.11 s).
- Tried, not kept: no governor at all (`MENDCODE_GC_FRAMES=0`: 0.14 s less, but 3 MB more footprint after the turn and 5 MB more
  peak), and young-generation collections with a full one every fourth (about 2 MB more footprint after a faux turn).

Measured on an M-series Mac shared with other work (load 3 to 4 during the runs), 5 alternating rounds of `real.ts
mendcode-balanced 1` per side and of pi, `chatgpt/gpt-6-luna` at low effort, medians [range]:

| | base 98b7d1ecd | change | pi |
|---|---:|---:|---:|
| turn CPU | 1.61 s [1.55-1.87] | 1.37 s [1.27-1.69] | 0.21 s [0.15-0.23] |
| footprint ready / after / rest | 63 / 68 / 67 MB | 64 / 68 / 66 MB | 81 / 74 / 74 MB |
| peak footprint | 76 MB | 75 MB | 98 MB |
| frames in the turn | 164 | 158 | 93 |
| binary | 73,406,816 B | 73,406,816 B | |

The whole machine was slower than in the morning's runs (the same base measured 1.0 s then); the difference between the columns is
what counts.

On the faux engine (`fauxturn.ts MODE=real`, not committed: the same prompt typed on the home, then a 4 s tool and a short answer),
the turn's main-thread profile samples went from 274 to 174 (drawing 140 → 81, commands 43 → 15), and the process CPU of that turn from 1,060 to 932 ms (medians of 6
alternating rounds). What is left is spread thin:
laying out the running block, the working row and the panels on each spinner tick (about 1 ms a frame), the engine's stream
parsing and the store, and the collector's own threads. pi's turn stays well below.

### Measured, overlap notes (2026-12-11)

[Overlap notes](overlap.md) add no start-up work: the tracker (`repo-overlap.ts`) is outside the start-up graph and loads with
the first shell or edit call while `overlap_notes` is on; `git status` runs only while calls overlap. `real.ts mendcode-balanced`,
3 alternating rounds of the base build against the change, medians:

| | Base | Change |
|---|---|---|
| Footprint at the prompt | 66 MB | 65 MB |
| Footprint after the reply | 76 MB | 75 MB |
| Peak footprint | 80 MB | 79 MB |
| Footprint at rest | 71 MB | 70 MB |
| Turn CPU | 1.07 s | 0.87 s |
| Disk per session | 2,702 B | 2,692 B |
| Binary | 73,554,560 B | 73,570,976 B |

Every difference is inside the spread of the runs; the binary grows by the new code (16 KB).

### Measured, syntax check after an edit (2026-12-18)

The [syntax check](syntax-check.md) adds no start-up work: `packages/tools/src/syntax-check.ts` is a chunk of its own (2.5 KB),
outside the start-up graph (guarded in `startup-graph.test.ts`), loaded with the first write while `syntax_check` is on. Start-up
chunks grew by 796 bytes (the option and the call in the engine). `perf-attrib.ts`, 3 faux-engine rounds a side: nothing above the
measured noise (footprint ready 59.3 / 59.5 MB, after 63.7 / 63.1 MB, binary bytes equal).

A real edit turn (`real.ts` with the prompt changed to one `edit` of `src/theme.ts`, minimalist tier, GPT-6-Luna, 3 alternating
rounds, medians):

| | Base | Change |
|---|---|---|
| Footprint at the prompt | 65 MB | 65 MB |
| Footprint after the reply | 68 MB | 68 MB |
| Peak footprint | 76 MB | 76 MB |
| Footprint at rest | 67 MB | 67 MB |
| Resident size after the reply | 147 MB | 148 MB |
| Turn CPU | 1.03 s | 1.06 s |

Every difference is inside the spread of the runs (turn CPU 0.87 to 1.46 s). Per check, in process (Bun 1.3.13, M-series Mac):
loading the module 0.7 ms and the first TypeScript parse 0.6 ms once; then a median of 0.07 ms for a 2.4 KB file, 0.11 ms for
8 KB, 0.21 ms for 19 KB and 0.05 ms for a 1 KB JSON file. Bun's parser keeps the memory of the largest file it parsed: about
1.5 MB after a 19 KB file, 5 MB after 280 KB and 13 MB after 680 KB; files over 256 KiB are skipped to keep that below about 5 MB.

### Measured, new models and free quota reads (2026-12-12)

Model discovery (`model-discovery.ts`), the usage-page readers (`chatgpt-usage.ts`, `claude-usage.ts`, engine-claude's
`usage-command.ts`) are outside the start-up graph: the discovery loads with its first sweep a minute after start, the readers
with their first read. The start-up chunks grow by 368 bytes (387,929 to 388,297, minified) of glue in modules already loaded.
At rest there is one more timer (the hourly sweep, unref'd); the free reads ride the quota schedule's existing tick and run
only while a terminal is attached: a 2 KB request every 5 minutes for ChatGPT, and a `claude` process (about 8 s, outside
MendCode's own process) every 15 minutes once a Claude turn ran here, skipped when a real turn gave a newer reading.
`real.ts mendcode-balanced`, 3 alternating rounds of the base build against the change, medians:

| | Base | Change |
|---|---|---|
| Footprint at the prompt | 65 MB | 65 MB |
| Footprint after the reply | 70 MB | 68 MB |
| Peak footprint | 75 MB | 75 MB |
| Footprint at rest | 68 MB | 69 MB |
| Turn CPU | 0.88 s | 0.78 s |
| Disk per session | 2,689 B | 2,689 B |
| Binary | 73,587,392 B | 73,603,808 B |

Every difference is inside the spread of the runs; the binary grows by the new code (16 KB).

### Fixed, client: many sub-agents at work (2026-12-11)

Measured with a probe (not committed) that drives the real app and screen (160 by 48, orbit panel on) with 16 sub-agents, each
starting, printing and ending a tool four times a second, as an engine's own sub-agents (items in the chat) or as child sessions
(`task.changed`); 5 s per scenario, 5 alternating rounds, medians. CPU is the process's, in ms per 5 s.

| scenario | CPU | frames | daemon requests |
|---|---:|---:|---:|
| idle chat, another session busy | 17 → 15 | 0 → 0 | 0 → 0 |
| viewing another session: engine sub-agents | 253 → 256 | 19 → 19 | 19 → 1 |
| viewing another session: child sessions | 346 → 220 | 38 → 19 | 38 → 1 |
| the busy chat, following the bottom | 1,137 → 518 | 28 → 28 | 19 → 1 |
| the busy chat, scrolled up | 1,172 → 654 | 29 → 28 | 19 → 1 |
| the busy chat, child sessions | 546 → 528 | 77 → 76 | 55 → 37 |
| inside a sub-agent's thread | 759 → 637 | 49 → 43 | 19 → 1 |
| switching threads (key to frame, median / max) | 2.2 / 11.2 → 2.4 / 12.7 ms | | |

What changed: a sub-agent's step re-laid out every block of the chat (`routeAgent` invalidated all counts); now only its call's
count is redone, and every block only when the sub-agent ends. Every non-delta event measured the chat twice even for a reader at
the bottom, where `onGrowth` ignores it; now only a scrolled-up reader is measured. The running block's rows kept for a frame had one
slot, so concurrent running calls each laid out up to three times a frame; they are kept per block. A `task.changed` of another
session's sub-agent bumped the panel's tree (a `session.tree` and a frame each); now only the open session's tree does. A session
moving from tool to tool asked for `background.list`; now a change of state does (the list's own changes arrive as
`session.background.changed`). In the daemon, `session.tree` parsed every task record of the data directory (9.6 of its 13 ms on a
data directory of 471 records) even for a chat with no sub-agent sessions; it now reads them only once the tree reaches one.

### Fixed, client and daemon: switching between a session and its sub-agents (2026-12-12)

Measured with a probe (not committed) that drives the real app and screen (160 by 48) against a source daemon on a copy of a
long-used data directory (a parent of 66,000 events with ten child sessions of 600 to 3,600 events, each one long turn of tool
calls), read-only and settled first. Ten switches per run: parent to a child, child to sibling, back to a kept child, `↑` to the
parent, through five children. Time is from the switch to the first frame equal to the settled screen; an intermediate frame is
one that differs from it before then (a placeholder name, a half-filled chat). 5 alternating rounds, medians; load average 20 to 35.

| | base | candidate |
|---|---:|---:|
| switch to a sub-agent not kept, median / p90 | 198 / 291 ms | 76 / 102 ms |
| switch to a kept chat, median / p90 | 25 / 39 ms | 26 / 34 ms |
| intermediate frames, 25 uncached switches | 63 | 0 |
| intermediate frames, 25 kept switches | 0 | 0 |
| client CPU per switch | 94 ms | 68 ms |
| footprint after the ten switches | 147 MB | 85 MB |
| while all five children stream: first frame of the chat, not kept, median / max | 36 / 462 ms (then grows) | 47 / 198 ms (whole) |
| while all five children stream: kept, median / max | 23 / 1,120 ms | 23 / 45 ms |

`real.ts` (compiled, balanced, 5 alternating rounds, base → candidate): RSS at the prompt 101 → 98 MB, footprint at the prompt
67 → 67 MB, after the reply 78 → 77 MB, peak 78 → 78 MB, turn CPU 1.0 → 1.0 s, CPU in the second idle 30 s 0.1 → 0.1 s, disk per
session 2,692 → 2,687 B; binary 73,620,224 B both.

What changed: a sub-agent's session is usually one turn, so its newest window begins inside that turn and the terminal read every
page back to the turn's start (up to eight, serially) to draw its closing line, which also made the chat too large to keep. The
newest window now carries that turn's `turn.started` (`EventsWindow.turnStarted`, one indexed read in the daemon) and the closing
line is drawn from it; with the message meta on, which counts the turn's calls, the pages are still read. Each page back laid out
every loaded block to keep a scroll anchor even for a reader at the bottom; only a reader scrolled up does now. The first frame
of an opening chat waited for its window only, then grew a page a frame; it now waits (at most `FIRST_FRAME_HOLD_MS`) for the
pages that fill the screen too. A switch within one family (a parent and its sub-agents share the Agents strip's list) sets the
parent and the list before the first frame, so the name no longer shows as `sub-agent` first, and it no longer reads the folder's
session list, a second task list or a second session detail. The opening window is asked right after the session's detail, ahead
of the model and the lists.

### A 60 MB `bun --compile` binary starts at 42 MB RSS before any of our code runs (a plain `bun` process

22 MB). `--bytecode` needs CommonJS output in Bun 1.3.13 and the entries use top-level await.

## Comparison with pi and Codex (manual)

The harness never launches pi or Codex because they write to `~/.pi` and `~/.codex`. To compare, run each with a throwaway `HOME` (`HOME=$(mktemp -d)`), let it reach its idle prompt, and read `ps -o rss= -p PID` for the client and its server or helper processes; then load a 1,000 and a 10,000 message session the same way each tool imports transcripts and read RSS again. Compare against the table above (client plus daemon), the same way: resident set, idle, after loading, after scrolling to the top.
