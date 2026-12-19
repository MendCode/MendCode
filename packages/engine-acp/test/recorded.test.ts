// Real agents' sessions, recorded by live.test.ts (MENDCODE_LIVE_ACP_RECORD=1) and scrubbed, played back to the engine: CI checks
// the engine against what OpenCode, Codex's and Claude's adapters, Hermes and Kimi CLI really send, without their accounts.
import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { replayTransport, runFlow, type Recording } from "./live/harness"

const RECORDINGS = join(import.meta.dir, "recordings")
const recordings = readdirSync(RECORDINGS).filter((name) => name.endsWith(".json")).sort()

describe("recorded sessions of real ACP agents", () => {
  test("there are recordings to replay", () => {
    expect(recordings.length).toBeGreaterThan(0)
  })

  for (const name of recordings) {
    test(name.replace(/\.json$/, ""), async () => {
      const recording = JSON.parse(readFileSync(join(RECORDINGS, name), "utf8")) as Recording
      const mismatches: string[] = []
      const processes = recording.processes.map((lines) => [...lines])
      const seen = await runFlow({
        flow: recording.flow,
        agent: recording.agent,
        // The replay answers whatever the agent was asked; the command is never started.
        config: { command: "replayed-agent", ...(modelOf(processes) ? { model: modelOf(processes)! } : {}) },
        cwd: "/work",
        transport: (index) => replayTransport(processes[index] ?? [], mismatches),
      })
      expect(mismatches).toEqual([])
      expect(seen).toEqual(recording.observed)
    }, 30_000)
  }
})

test("a replay reports another answer or another mode than the recorded one, not only another call", () => {
  const mismatches: string[] = []
  const line = (message: object) => JSON.stringify({ jsonrpc: "2.0", ...message })
  const replay = replayTransport([
    { dir: "out", line: line({ id: 0, result: { outcome: { outcome: "selected", optionId: "reject" } } }) },
    { dir: "out", line: line({ id: 5, method: "session/set_mode", params: { sessionId: "s", modeId: "read-only" } }) },
    { dir: "out", line: line({ id: 6, method: "session/set_mode", params: { sessionId: "s", modeId: "plan" } }) },
  ], mismatches)
  replay.write(line({ id: 0, result: { outcome: { outcome: "selected", optionId: "once" } } }))
  replay.write(line({ id: 5, method: "session/set_mode", params: { sessionId: "s", modeId: "agent-full-access" } }))
  replay.write(line({ id: 6, method: "session/set_mode", params: { modeId: "plan", sessionId: "s" } }))
  expect(mismatches).toHaveLength(2)
  expect(mismatches[0]).toContain("once")
  expect(mismatches[1]).toContain("agent-full-access")
})

/** The model the live run switched to, read back from its `session/set_config_option` or `session/set_model`, so the replay asks for it too. */
function modelOf(processes: Recording["processes"]): string | undefined {
  for (const { dir, line } of processes.flat()) {
    if (dir !== "out") continue
    const message = JSON.parse(line) as { method?: string; params?: { configId?: string; value?: string; modelId?: string } }
    if (message.method === "session/set_config_option" && message.params?.configId === "model") return message.params.value
    if (message.method === "session/set_model") return message.params?.modelId
  }
  return undefined
}
