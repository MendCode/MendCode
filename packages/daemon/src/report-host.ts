import type { UsageReport, UsageWasteReport } from "@mendcode/protocol"
import { openStore, type Store } from "@mendcode/store"
import type { WastePrice } from "./usage-waste"
import type { HostedReport, ReportAnswer, ReportRequest, Tariffs } from "./report-hosted"

/**
 * The process a heavy report runs in (`__report-host` in the compiled binary, `bun report-host.ts` from source): it reads the
 * database beside the daemon, answers one request and leaves with the memory it took. The daemon keeps answering meanwhile.
 */
export async function buildReport(store: Store, request: ReportRequest, tariffs: (models: Array<[string, string]>) => Promise<Tariffs>): Promise<HostedReport> {
  if (request.kind === "storage") return store.storageReport()
  if (request.kind === "stats") return store.sessionStats.get(request.sessionId, request.now) ?? null
  const { createUsageQuery, createUsageWaste, usageScope } = await import("./usage")
  if (request.kind === "usage") {
    const [{ usageBreakdown }, { usageLaunched }] = await Promise.all([import("./usage-breakdown"), import("./usage-launched")])
    const { query } = request
    const visible = usageScope(store, query, request.defaultDirectory)
    const report = createUsageQuery(store, request.defaultDirectory, usageBreakdown)(query, request.today, visible)
    const launched = await usageLaunched({ store, from: query.from, to: query.to, ...(visible.kind === "global" ? {} : { directories: visible.directories }), harnesses: report.harnesses })
    return { ...report, launched } satisfies Omit<UsageReport, "quotas">
  }
  const known = await tariffs(store.usageCalls.models())
  const prices = new Map<string, WastePrice>(known.prices.map(([provider, model, price]) => [`${provider}\0${model}`, price]))
  const types = new Map(known.types)
  return createUsageWaste({
    store,
    ...(request.defaultDirectory ? { defaultDirectory: request.defaultDirectory } : {}),
    now: () => request.now,
    settings: () => store.settings.get(),
    price: (provider, model) => prices.get(`${provider}\0${model}`),
    providerType: (id) => types.get(id),
    feature: (id) => request.features[id],
  })(request.query) satisfies UsageWasteReport
}

export async function runReportHost() {
  // The daemon went away: nobody waits for the answer.
  process.on("disconnect", () => process.exit(0))
  const next = () => new Promise<unknown>((resolve) => process.once("message", resolve))
  const send = (answer: ReportAnswer) => new Promise<void>((resolve) => { process.send!(answer, undefined, undefined, () => resolve()) })
  const asked = next()
  await send({ ready: true })
  const request = await asked as ReportRequest
  let store: Store | undefined
  try {
    store = openStore({ dir: request.dir, reader: true, now: () => request.now })
    const report = await buildReport(store, request, async (models) => {
      const answer = next()
      await send({ models })
      return await answer as Tariffs
    })
    await send({ report })
  } catch (error) {
    await send({ error: error instanceof Error ? error.message : String(error) })
  } finally {
    store?.close()
  }
  process.exit(0)
}

if (import.meta.main) await runReportHost()
