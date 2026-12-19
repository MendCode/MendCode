// Opt-in: runs the ACP engine against real agents installed and signed in on this machine. Off unless MENDCODE_LIVE_ACP=1.
//
//   MENDCODE_LIVE_ACP=1 bun test packages/engine-acp/test/live.test.ts
//
// Agents: MENDCODE_LIVE_ACP_AGENTS='{"<name>": {"command": "…", "args": […], "env": {…}, "model": "…"}}', else the ones found on PATH
// (`opencode acp`, `kimi acp`); `"skip": {"<flow>": "why"}` skips a flow an agent cannot pass by design. MENDCODE_LIVE_ACP_FLOWS=reply,tool picks flows. MENDCODE_LIVE_ACP_RECORD=1 writes each run, scrubbed,
// to test/recordings/<agent>-<flow>.json for recorded.test.ts (read the file before committing it).
import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir, userInfo } from "node:os"
import { join } from "node:path"
import { FLOWS, recordingTransport, runFlow, scrub, spawnAgent, type FlowName, type Line, type LiveAgent, type Observation, type Recording } from "./live/harness"

const LIVE = process.env.MENDCODE_LIVE_ACP === "1"
const RECORDINGS = join(import.meta.dir, "recordings")

function agents(): Record<string, LiveAgent> {
  if (process.env.MENDCODE_LIVE_ACP_AGENTS) return JSON.parse(process.env.MENDCODE_LIVE_ACP_AGENTS) as Record<string, LiveAgent>
  const found: Record<string, LiveAgent> = {}
  if (Bun.which("opencode")) found.opencode = { command: "opencode", args: ["acp"], skip: { image: "its default model may not take images; name one that does" } }
  if (Bun.which("kimi")) found.kimi = { command: "kimi", args: ["acp"] }
  return found
}

const flows = (process.env.MENDCODE_LIVE_ACP_FLOWS?.split(",").filter((flow): flow is FlowName => (FLOWS as readonly string[]).includes(flow)) ?? [...FLOWS])

/** What every real agent must do, whatever its model says. */
function check(flow: FlowName, seen: Observation, cwd: string) {
  expect(seen.itemErrors).toEqual([])
  // MendCode offers no file system or terminal: an agent that asks anyway (OpenCode mirrors an approved edit with fs/write_text_file)
  // gets method-not-found and must cope, as the outcomes below check. Nothing else may be asked of MendCode.
  expect(seen.agentRequests.filter((method) => method !== "session/request_permission" && !/^(fs|terminal)\//.test(method))).toEqual([])
  switch (flow) {
    case "reply":
      expect(seen.outcomes).toEqual(["ok"])
      expect(seen.found).toEqual([true])
      break
    case "tool":
      expect(seen.outcomes).toEqual(["ok"])
      expect(seen.toolCards).toBeGreaterThan(0)
      expect(readFileSync(join(cwd, "note.txt"), "utf8").trim().toLowerCase()).toBe("hello")
      break
    case "deny":
      expect(seen.outcomes).toEqual(["ok"])
      // In MendCode's ask mode the agent must ask before a shell command; the denial must hold.
      expect(seen.asked.length).toBeGreaterThan(0)
      expect(existsSync(join(cwd, "denied.txt"))).toBe(false)
      break
    case "cancel":
      expect(seen.outcomes).toEqual(["ok", "ok"])
      expect(seen.found).toEqual([true])
      break
    case "load":
      expect(seen.outcomes).toEqual(["ok", "ok"])
      if (seen.loaded) expect(seen.found).toEqual([true, true])
      break
    case "image":
      expect(seen.outcomes).toEqual(["ok"])
      if (seen.imageSent) expect(seen.found).toEqual([true])
      break
  }
}

describe.skipIf(!LIVE)("real ACP agents", () => {
  for (const [agent, config] of Object.entries(agents())) {
    for (const flow of flows) {
      test.skipIf(config.skip?.[flow] !== undefined)(`${agent}: ${flow}${config.skip?.[flow] ? ` (${config.skip[flow]})` : ""}`, async () => {
        const cwd = realpathSync(mkdtempSync(join(tmpdir(), "acp-live-")))
        const processes: Line[][] = []
        try {
          const seen = await runFlow({ flow, agent, config, cwd, transport: (index) => recordingTransport(spawnAgent(config, cwd), (processes[index] = [])) })
          console.log(`${agent} ${flow}: ${JSON.stringify(seen)}`)
          if (process.env.MENDCODE_LIVE_ACP_RECORD === "1") {
            mkdirSync(RECORDINGS, { recursive: true })
            const user = userInfo().username
            const recording: Recording = { agent, flow, observed: seen, processes: processes.map((lines) => scrub(lines, { cwd, home: homedir(), user })) }
            writeFileSync(join(RECORDINGS, `${agent}-${flow}.json`), `${JSON.stringify(recording, null, 1)}\n`)
          }
          check(flow, seen, cwd)
        } finally {
          rmSync(cwd, { recursive: true, force: true })
        }
      }, 240_000)
    }
  }
})
