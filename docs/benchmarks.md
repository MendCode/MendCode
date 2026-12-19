# Benchmarks

Every number MendCode publishes about its own weight, with the machine, the method and the command that repeats it. The
[README](../README.md#benchmarks) carries the short tables; [performance](performance.md) and [storage](storage.md) keep the
budgets, the history of each change and the A/B method used before a change is integrated.

## The run of 2026-12-11

MacBook Pro (Mac16,8), Apple M4 Pro, 24 GB RAM, macOS 27.2.1 (26B131), arm64. MendCode was the compiled build of source revision
`a4e99726` (`bun scripts/build.ts`, Bun 1.3.13). Every run used temporary HOME and data directories; none read or wrote a
user's data.

The machine was shared with other builds and test suites: the one-minute load average was 34 to 113 (median 61) during the
logged-in runs and 54 to 83 during the others. Two consequences, stated once:

- **Memory is judged by the physical footprint** (`proc_pid_rusage` on macOS, [perf-proc.ts](../scripts/perf-proc.ts)). Under
  that load the system compressed idle pages, so the resident size (RSS) of the same process moved by 50 to 100 MB between
  identical runs, and an RSS after a reply could be lower than the one before it. RSS is in the raw output, not in the tables.
- **Times are slower than on an idle machine**, for every tool alike; the runs alternate so each tool saw the same load. The
  start-up and frame times below are given twice: today's, and the latest record from an idle machine with its date.

### A real turn, logged in

Each tool in a pseudo-terminal of 160×45 with a temporary HOME holding only a copy of its own login, in a small git project,
answering the same read-only question (`Read src/theme.ts and list each color name with its hex value. Do not edit any file.`)
on `gpt-6-luna` at low effort. Memory is the whole process tree 12 s after start (at the prompt), right after the reply, and
after 30 s at rest; turn CPU is the tree's CPU time from Enter to the settled reply; disk is every byte the session stored.
Five rounds, the tools alternating inside each round and the order rotated every round; median [range].

| Footprint, MB | At the prompt | After the reply | At rest | Peak | Turn CPU | CPU over 30 s at rest | Disk per session |
|---|---|---|---|---|---|---|---|
| MendCode minimalist | 65 [65–71] | 77 [74–80] | 70 [69–71] | 80 [77–84] | 0.97 s [0.91–1.15] | 0.19 s [0.15–0.33] | 2.60 KB |
| MendCode balanced | 66 [65–73] | 79 [72–80] | 70 [70–71] | 80 [76–81] | 0.99 s [0.83–1.15] | 0.26 s [0.16–0.36] | 2.70 KB |
| MendCode full | 67 [66–71] | 78 [73–83] | 72 [71–72] | 84 [77–85] | 0.99 s [0.95–1.08] | 0.20 s [0.12–0.34] | 2.68 KB |
| Codex CLI 0.166.0 | 94 [76–132] | 443 [282–624] | 541 [352–686] | 545 [356–690] | 6.67 s [1.89–10.65] | 1.12 s [1.01–1.73] | 110 KB |
| pi 0.85.1 | 81 [48–86] | not measured | | | | | |

- **pi** answered no turn: its copied login was refused (`refresh_token_reused`), so only its prompt is a measurement. The
  2026-11-25 run, when its login worked, is under [earlier records](#earlier-records).
- **Codex CLI** ran with `-s workspace-write -a never`: with `-s read-only` this version declines to read the file. Its replies
  took 17 to 137 s under the load (MendCode's 12 to 19 s), which is most of its turn CPU's spread.
- Disk per session is the sum of every column of every row of that session in MendCode's store, and the session files for Codex.

### Memory without a login

`bun scripts/perf.ts --mode daemon,solo --messages 0,1000,10000`: the compiled daemon on the offline faux engine, and the
compiled terminal client against it in a fresh process, with a session of 0, 1,000 and 10,000 messages.

| Footprint, MB | 0 messages | 1,000 | 10,000 |
|---|---|---|---|
| Daemon, idle / with a terminal attached | 53.2 / 55.3 | 52.6 / 55.3 | 52.5 / 55.2 |
| Terminal client, idle / after paging up and streaming | 26.2 / 78.7 | 28.8 / 92.3 | 28.3 / 74.8 |
| One process (the default), idle / after paging up and streaming | 53.9 / 121.2 | 57.2 / 165.9 | 56.6 / 121.5 |

### Start-up

| | Today (load 54–83) | Latest idle record |
|---|---|---|
| Modules evaluated at start | 243 modules, 4,665,443 bytes of chunks | |
| `mendcode --help`, 40 alternating warm runs | 29.3 ms [20.2–95.9]; Codex CLI 23.4 ms [14.1–65.1] | 7.2–7.8 ms; Codex CLI 9.2–10.8 ms (2026-12-10) |
| First frame of the terminal, running daemon, empty session, 8 cold launches | 566 ms [366–1,008] | 138 ms [133–149] (2026-11-25) |
| Until a typed key shows, same runs | 649 ms [615–1,060] | 145 ms (2026-11-25) |
| Exit (Ctrl+X q), same runs | 18.8 ms [13–46] | |

The module count is the start-up graph of the terminal at its prompt (`perf-attrib.ts`), the measure every change is held to:
a new feature loads on first use, not at start ([performance](performance.md#attribution-ab-scriptsperf-attribts)).

### Disk per session

| Measure | Result |
|---|---|
| A real one-prompt session, logged in (table above) | 2.60–2.70 KB |
| The same shape on the faux engine, `real-session-disk.test.ts` (budget 2,650 B) | 2,552 B |
| Synthetic session of 8 turns, 3 tool calls a turn, 60-session batch, after compression and sharing | 154,010 B (29% of the 536,030 B it would take unshared) |
| 2,000 synthetic sessions: database, WAL and blobs | 231,784,448 B (221.0 MiB, 115,892 B a session) |
| A fork of a 40-turn session, shared against copied | 59 KB against 235 KB (25%) |
| 100 offline sessions through the store's API (`session-disk-probe.ts`): file growth per session | MendCode 3,277 B; pi's session manager 2,140 B file, 4,096 B allocated |

The offline probe writes the same request, tool call and answer through each tool's own persistence code, with no model and no
interface; MendCode's file grows by whole database pages, so its per-session figure is the page growth divided by 100.

### Install size

| | Bytes on disk |
|---|---|
| MendCode, the one `mendcode` binary | 73,554,560 B (73.6 MB) |
| Codex CLI 0.166.0, its release directory | 426.8 MB (the binary alone 269.0 MB) |

### Light worktrees

A worktree MendCode makes for a task, a workflow agent or a loop clones the checkout's files and `node_modules` copy-on-write
where the disk can ([storage](storage.md#light-worktrees)). Measured on a copy of a pnpm monorepo (2 apps and 8 packages, 1,822
tracked files, 726 MB `node_modules`), seven alternating rounds:

| | Disk (free space lost) | Time |
|---|---|---|
| Light worktree, `node_modules` included and ready | 13 MB [12.9–13.1] | 3.3 s [1.9–4.9] |
| Plain `git worktree add`, no dependencies | 81 MB | 2.8 s [1.4–3.8] |
| Plain, then `pnpm install --frozen-lockfile --offline` | | + 5.1 s [4.1–7.4] |

Disk was measured on an APFS volume of its own (a sparse disk image), where no other writer moves the free space; time on the
internal disk under the day's load. The record from an idle machine (2026-12-11, [storage](storage.md#light-worktrees)): light
6–12 MB in 1.0–1.1 s, plain 76 MB in 0.5–3.7 s, plain plus an install that copies (npm) 906 MB and 25–31 s more.

### Drawing and streaming

`bun scripts/perf.ts`, same run as the memory table, frame p95 in ms at 0 / 1,000 / 10,000 messages:

| | Today (load 54–69) | Latest idle record |
|---|---|---|
| One process, one streamed delta | 3.8 / 2.9 / 2.5 | 2.6 / 3.7 / 3.8 with a separate daemon (2026-11-25) |
| One process, page up / page down | 6.2 / 13.6 / 17.1, 1.5 / 2.2 / 1.9 | 2.1 / 3.1 / 3.0, the larger of the two (2026-11-25) |

The real CLI against a faux daemon (`perf-real.ts`, three runs): an 18 KB reply streams in 505 ms [442–674] with 62 ms of the
terminal's CPU and 33 ms of the daemon's; a key typed at the prompt shows in 10.7 ms (median of the run medians; 6.9 ms after a
minute at rest).

### Switching chats and `/restart`

These come from probes that are not in the repository (they replay a copy of a long-used data directory, or need a build
installed under an open terminal); each is dated in [performance](performance.md):

- Switching to another chat on a data directory with hundreds of sessions: median 82–85 ms, p90 119–122 ms (2026-11-22).
- `/restart` into a newly installed build: a typed key shows 578 ms after Enter (1,589 ms before), 2026-12-07.

## How to reproduce

Run everything from a checkout with `bun install` done; nothing touches `~/.mendcode` or a login unless the row says so.

| Number | Command |
|---|---|
| Build | `bun scripts/build.ts --outfile dist/probe/mendcode` |
| Memory without a login, frames, `help` start-up | `bun scripts/perf.ts --mode daemon,solo --messages 0,1000,10000` |
| Terminal first frame, typed key, exit | `bun scripts/perf-real.ts --binary dist/probe/mendcode --scenario startup --runs 8` |
| Streamed reply, key latency, CPU at rest (faux engine) | `bun scripts/perf-real.ts --binary dist/probe/mendcode --runs 3 --idle-seconds 30` |
| Modules at start, JS heap by type, disk per table | `bun scripts/perf-attrib.ts --base dist/probe/mendcode --cand dist/probe/mendcode --rounds 1 --markdown` |
| `--help` against another CLI | `bun scripts/bench-start.ts --runs 40 dist/probe/mendcode "$(command -v codex)"` |
| Synthetic disk per session, 2,000 sessions, forks | `MEND_DISK_REPORT=1 bun test packages/store/test/disk-budget.test.ts` |
| Real-shaped session on the faux engine | `MEND_DISK_REPORT=1 bun test packages/daemon/test/real-session-disk.test.ts` |
| Offline persistence against pi | `bun scripts/session-disk-probe.ts --pi-manager /absolute/path/to/pi-coding-agent/dist/core/session-manager.js` |
| Light worktrees | `bun scripts/bench-worktrees.ts --repo COPY --into DIR --rounds 7` (see the script's header for the separate volume) |
| Install size | `ls -l dist/probe/mendcode`; for another tool, `du -sk` of what its installer wrote |

The logged-in comparison is not a script in the repository, because it copies a login file: run each tool with
`HOME=$(mktemp -d)` holding a copy of that tool's login only, in a pseudo-terminal of 160×45, wait 12 s, read the footprint of
its process tree with `scripts/perf-proc.ts`, type the question above, wait until the screen holds the answer and has been still
for 6 s, read again, wait 30 s, read again, then sum what the session stored. Alternate the tools and take medians. For MendCode,
`bun scripts/perf-real.ts` measures the same phases without a login, on the faux engine.

## Earlier records

The run of 2026-11-25 (source revision `aca4e43b`, Bun 1.4.5, load average 0.5–9.7, median 1.2) was the README's measurement
record until this page. Logged in, the same question, five alternating launches, medians:

| | RSS, prompt / reply (MB) | Footprint, prompt / reply (MB) | Turn CPU | CPU over 30 s at rest | Disk per session |
|---|---|---|---|---|---|
| MendCode balanced | 104 / 121 | 48 / 54 | 1.29 s | 0.20 s | 2.7 KB |
| pi 0.85.1 | 133 / 141 | 81 / 89 | 0.44 s | 0.00 s | 2.85 KB |
| Claude Code 2.1.330 (Haiku) | 299 / 328 | 158 / 167 | 1.28 s | 0.47 s | 315 KB |
| Codex CLI 0.166.0 | 331 / 577 | 230 / 413 | 2.62 s | 2.63 s | 110 KB |

The same day, offline (load average 1.0–1.5):

| Measure | Result | Method |
|---|---|---|
| Compiled CLI `help` start-up | 34.1–34.3 ms | `compiledTarget` + `measureCliStartup` from [perf.ts](../scripts/perf.ts) (before the help table of 2026-12-10) |
| Daemon RSS, idle / with a client attached | 71–72 MB / 97–107 MB | `bun scripts/perf.ts --mode daemon,solo`, 0 / 1,000 / 10,000 messages, two runs |
| Client RSS, idle / after scrolling and streaming | 57–64 MB / 109–154 MB | Same run |
| First frame, separate daemon | 115–127 ms / 125–129 ms / 140 ms | Same run, 0 / 1,000 / 10,000 messages |
| Scroll frame p95 | 2.1 ms / 3.1 ms / 3.0 ms | Same run, the larger of page up and page down |
| Streaming frame p95 | 2.6 ms / 3.7 ms / 3.8 ms | Three runs on `48c5ee58`, load 2.6 to 3.1 |
| One process, RSS idle / after use | 94 / 170 MB (0 messages), 110 / 218 MB (10,000) | Same run as the daemon rows ([design](design/memory-single-process.md)) |
| One process, frame p95, scroll / stream | 3.2 to 5.2 ms / 3.4 to 5.5 ms | Same run |
| One process, first frame | 199–205 ms / 206–207 ms / 212 ms | Same run ([performance](performance.md#solo-mode-one-process)) |

The binary in that run was 98.8 MB on Bun 1.4.5. The 73.6 MB build [above](#install-size) used Bun 1.3.13. Releases now use Bun 1.4.5. The full tables of that run, the Bun
1.3.13 to 1.4.5 comparison and every earlier change are in [performance](performance.md).
