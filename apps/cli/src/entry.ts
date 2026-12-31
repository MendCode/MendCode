#!/usr/bin/env bun
export {}

// `--help`, `--version` and `<command> --help` print the answer the build captured from the full program (fast-help.ts) without
// loading it; arguments the build has no answer for go on below. `-h`/`-v` are the same words, as the global options read them.
const words = process.argv.slice(2, 4).map((word) => word === "-h" ? "--help" : word === "-v" ? "--version" : word)
if (process.argv.length <= 4 && (words.includes("--help") || words.includes("--version") || words[0] === "help") && (await import("./fast-help")).printHelp(words)) process.exit(0)

// Keep daemon validation and storage out of the terminal client's startup graph.
if (process.argv[2] === "__daemon") await import("../../../packages/daemon/src/main")
else if (process.argv[2] === "__cold-storage") await (await import("../../../packages/daemon/src/cold-storage-worker")).coldWorkerMain()
// A report over the whole database (storage, usage) runs there, never on the daemon's loop (packages/daemon/src/report-host.ts).
else if (process.argv[2] === "__report-host") await (await import("../../../packages/daemon/src/report-host")).runReportHost()
else if (process.argv[2] === "__unpack-image") await (await import("../../../packages/daemon/src/unpack-image")).runImageUnpack()
// The sandboxed process a workflow script runs in: it loads only the script runtime, never the CLI or the daemon.
// A first code graph build scans its files there, with every JIT tier on (packages/codegraph/src/scan-host.ts).
else if (process.argv[2] === "__codegraph-scan") await (await import("../../../packages/codegraph/src/scan-host")).runScanHost()
// The code panel's overview of a project the daemon does not hold: its index loads, refreshes and leaves with this process.
else if (process.argv[2] === "__codegraph-overview") await (await import("../../../packages/codegraph/src/overview-host")).runOverviewHost()
// Transcript pictures are decoded and scaled there, with every JIT tier on (apps/cli/src/ui/image-host.ts).
else if (process.argv[2] === "__image-host") await (await import("./ui/image-host")).runImageHost()
else if (process.argv[2] === "__script-host") await (await import("../../../packages/workflows/src/script-host")).runScriptHost()
else {
  // Before main reads the data directory: an earlier version's ~/.mendcode-v2 becomes ~/.mendcode once (data-dir-move.ts).
  await (await import("./data-dir-move")).moveDataDirAtStart()
  await import("./main")
}
