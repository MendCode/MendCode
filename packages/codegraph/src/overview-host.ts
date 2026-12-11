import { createIndexer } from "./indexer"
import { fileOverview, walkStamp, type OverviewReply, type OverviewRequest } from "./overview"
import { MAX_INDEXED_FILES } from "./types"

/**
 * The host side of a hosted overview (`__codegraph-overview` in the compiled binary, `bun overview-host.ts` from source): reads one
 * request from stdin and writes one JSON line, `{ stamp, overview? }`. It walks the project and gives the stamp of what it saw; when that
 * is the stamp of the overview the daemon already holds it stops there (no index loaded, no overview drawn). Otherwise it brings the
 * project's index up to date (and saves it) like the daemon's own indexer would and draws the overview. The walks, the index, the graph
 * and their garbage leave with the process, never on the daemon's loop.
 */
export async function runOverviewHost() {
  const request = JSON.parse(await Bun.stdin.text()) as OverviewRequest
  const signal = new AbortController().signal
  const scope = request.scope?.length ? request.scope : undefined
  const stamp = await walkStamp(request.cwd, request.maxFiles ?? MAX_INDEXED_FILES, signal, scope)
  const reply: OverviewReply = { stamp }
  if (stamp !== request.stamp) {
    const indexer = createIndexer({ cacheDir: request.cacheDir, now: Date.now, ...(request.maxFiles ? { maxFiles: request.maxFiles } : {}), ...(scope ? { walkOptions: () => ({ scope }) } : {}) })
    reply.overview = fileOverview({ graph: await indexer.graph({ cwd: request.cwd, signal }), limit: request.limit })
  }
  const out = Bun.stdout.writer()
  out.write(`${JSON.stringify(reply)}\n`)
  await out.end()
}

if (import.meta.main) await runOverviewHost()
