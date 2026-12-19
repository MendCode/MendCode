import { expect, test } from "bun:test"
import { MAX_FRAME_BYTES, type WorkflowSummary } from "@mendcode/protocol"
import { createHubWorkflows } from "../src/sync/hub-workflows"

/** A summary the hub lists; only the fields the device reads matter here. */
const summary = (state: string, updatedAt: number, extra: Record<string, unknown> = {}) => ({ workflowId: "wf_1", directory: "/hub/app", state, updatedAt, originSessionId: "ses_root", ...extra }) as unknown as WorkflowSummary

function hubWorkflows(list: () => Promise<WorkflowSummary[]>, answers: Record<string, Record<string, unknown>> = {}) {
  const emitted: Array<{ workflow: WorkflowSummary; deleted?: boolean }> = []
  const workflows = createHubWorkflows({
    hub: "vps",
    now: () => 0,
    send: async (command) => command.type === "workflow.list" ? { ok: true, result: { workflows: await list() } } : { ok: true, result: answers[command.type as string] ?? {} },
    hasChats: () => true,
    local: async (directory) => directory.replace("/hub", "/here"),
    toRemote: (directory) => directory.replace("/here", "/hub"),
    emit: (event) => void emitted.push(event),
  })
  const listed = async () => ((await workflows.merge({}, { ok: true, result: { workflows: [] } })) as { ok: true; result: { workflows: WorkflowSummary[] } }).result.workflows
  return { workflows, emitted, listed }
}

test("a run that ends while the hub's first list is still being read ends on the device too", async () => {
  let answer: (runs: WorkflowSummary[]) => void = () => {}
  const { workflows, listed } = hubWorkflows(() => new Promise((resolve) => { answer = resolve }))
  const first = listed()
  await Bun.sleep(0)
  // The hub's change frame arrives before its list answer is in.
  await workflows.changed({ type: "workflow.changed", workflow: summary("completed", 20) })
  answer([summary("running", 10)])
  await first
  const runs = await listed()
  expect(runs.map((run) => run.state)).toEqual(["completed"])
})

test("a live change that comes while the held changes are still being applied lands after them, never under an older one", async () => {
  let answer: (runs: WorkflowSummary[]) => void = () => {}
  let slow = 1
  const emitted: Array<{ workflow: WorkflowSummary; deleted?: boolean }> = []
  const workflows = createHubWorkflows({
    hub: "vps",
    now: () => 0,
    send: async (command) => command.type === "workflow.list" ? { ok: true, result: { workflows: await new Promise<WorkflowSummary[]>((resolve) => { answer = resolve }) } } : { ok: true, result: {} },
    hasChats: () => true,
    // The held change's folder takes a while to map, so a live change has every chance to overtake it.
    local: async (directory) => { if (directory === "/hub/slow" && slow-- > 0) await Bun.sleep(40); return directory.replace("/hub", "/here") },
    toRemote: (directory) => directory.replace("/here", "/hub"),
    emit: (event) => void emitted.push(event),
  })
  const listed = async () => ((await workflows.merge({}, { ok: true, result: { workflows: [] } })) as { ok: true; result: { workflows: WorkflowSummary[] } }).result.workflows
  const first = listed()
  await Bun.sleep(0)
  await workflows.changed({ type: "workflow.changed", workflow: summary("running", 10, { workflowId: "wf_2", directory: "/hub/slow" }) })
  answer([])
  await Bun.sleep(5)
  await workflows.changed({ type: "workflow.changed", workflow: summary("completed", 20, { workflowId: "wf_2", directory: "/hub/slow" }) })
  await first
  expect((await listed()).find((run) => run.workflowId === "wf_2")?.state).toBe("completed")
})

test("a deletion that arrives while the first list is read removes the run once the list is in", async () => {
  let answer: (runs: WorkflowSummary[]) => void = () => {}
  const { workflows, listed } = hubWorkflows(() => new Promise((resolve) => { answer = resolve }))
  const first = listed()
  await Bun.sleep(0)
  await workflows.changed({ type: "workflow.changed", workflow: summary("running", 10), deleted: true })
  answer([summary("running", 10)])
  await first
  expect(await listed()).toEqual([])
})

test("reading a run in full (workflow.get) shows it with this machine's folder but leaves the listed summary as it was", async () => {
  const full = { workflowId: "wf_1", directory: "/hub/app", state: "running", updatedAt: 30, script: { budget: 3 } }
  const { workflows, emitted, listed } = hubWorkflows(async () => [summary("running", 10, { rounds: 2, phases: ["plan"] })], { "workflow.get": { workflow: full } })
  await listed()
  const read = await workflows.forward({ type: "workflow.get", workflowId: "wf_1" })
  expect(read).toMatchObject({ ok: true, result: { workflow: { directory: "/here/app", hub: "vps", script: { budget: 3 } } } })
  expect(emitted).toEqual([])
  expect((await listed())[0]).toMatchObject({ rounds: 2, phases: ["plan"], updatedAt: 10 })
})

test("a held change older than the listed run never puts it back to an earlier state", async () => {
  let answer: (runs: WorkflowSummary[]) => void = () => {}
  const { workflows, listed } = hubWorkflows(() => new Promise((resolve) => { answer = resolve }))
  const first = listed()
  await Bun.sleep(0)
  // The change frame left the hub before the list was made: the list already holds the run's later state.
  await workflows.changed({ type: "workflow.changed", workflow: summary("running", 10) })
  answer([summary("completed", 20)])
  await first
  expect((await listed()).map((run) => run.state)).toEqual(["completed"])
})

test("the device's runs and the hub's together are cut to one frame, newest first, and the rest are counted", async () => {
  const pad = "x".repeat(2_000)
  const hubRuns = Array.from({ length: 100 }, (_, index) => ({ ...summary("completed", 1_000 + index, { objective: pad }), workflowId: `wf_hub_${index}` }))
  const ownRuns = Array.from({ length: 100 }, (_, index) => ({ ...summary("completed", 2_000 + index, { objective: pad }), workflowId: `wf_own_${index}` }))
  const { workflows } = hubWorkflows(async () => hubRuns as WorkflowSummary[])
  const merged = await workflows.merge({}, { ok: true, result: { workflows: ownRuns } }) as { ok: true; result: { workflows: WorkflowSummary[]; omitted?: number } }
  expect(Buffer.byteLength(JSON.stringify(merged.result))).toBeLessThan(MAX_FRAME_BYTES)
  expect(merged.result.workflows.length + (merged.result.omitted ?? 0)).toBe(200)
  expect(merged.result.omitted).toBeGreaterThan(0)
  expect(merged.result.workflows[0]!.updatedAt).toBe(2_099)
})
