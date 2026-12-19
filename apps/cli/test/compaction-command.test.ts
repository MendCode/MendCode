import { expect, test } from "bun:test"
import type { Settings } from "@mendcode/protocol"
import { parseAutomation, runAutomation, type Automation, type AutomationDeps } from "../src/automation"
import { aheadSpans } from "../src/view/ahead-mark"
import { statusLineSpans } from "../src/view/status-line"
import { glyphs } from "../src/ui/theme"

function parsed(...args: string[]): Automation {
  const result = parseAutomation(args)
  if (result.ok !== true) throw new Error(JSON.stringify(result))
  return result.command
}

/** A daemon that holds `settings` and applies each `settings.set` patch the way the store does: a top-level key replaced, null cleared. */
function daemon(settings: Settings) {
  const sent: Array<Record<string, unknown>> = [], out: string[] = [], err: string[] = []
  let current: Record<string, unknown> = { ...settings }
  const send = async (command: Record<string, unknown>) => {
    sent.push(command)
    if (command.type === "settings.set") {
      for (const [key, value] of Object.entries(command.patch as Record<string, unknown>)) {
        if (value === null) delete current[key]
        else current = { ...current, [key]: value }
      }
    }
    return { ok: true, result: { settings: current } }
  }
  const deps = { client: { send }, cwd: "/work/project", out: { write: (text: string) => out.push(text) }, err: { write: (text: string) => err.push(text) }, now: () => 1000, listen: () => {}, onInterrupt: () => {} } as unknown as AutomationDeps
  return { sent, out, err, deps, settings: () => current as Settings }
}

test("mendcode compaction status shows every setting in force, defaults marked", async () => {
  const h = daemon({ compaction: { ahead_start: 85 } })
  expect(await runAutomation(parsed("compaction"), h.deps)).toBe(0)
  const text = h.out.join("")
  expect(text).toContain("mode             ahead (default)")
  expect(text).toContain("ahead_start      85% of the compaction point")
  expect(text).toContain("ahead_swap       100% (default)")
  expect(text).toContain("idle             off (feature idle_compact)")
  expect(h.sent.map((command) => command.type)).toEqual(["settings.get"])
})

test("mode, set and reset change only their own fields of the compaction object", async () => {
  const h = daemon({ compaction: { tail_turns: 3, auto: false } })
  expect(await runAutomation(parsed("compaction", "mode", "classic"), h.deps)).toBe(0)
  // `auto: false` is the older spelling of off: a chosen mode replaces it.
  expect(h.settings().compaction).toEqual({ tail_turns: 3, mode: "classic" })
  expect(await runAutomation(parsed("compaction", "set", "ahead_swap", "95"), h.deps)).toBe(0)
  expect(await runAutomation(parsed("compaction", "set", "ahead_idle", "off"), h.deps)).toBe(0)
  expect(h.settings().compaction).toEqual({ tail_turns: 3, mode: "classic", ahead_swap: 95, ahead_idle: false })
  expect(await runAutomation(parsed("compaction", "mode", "ahead"), h.deps)).toBe(0)
  expect(await runAutomation(parsed("compaction", "reset", "ahead_swap"), h.deps)).toBe(0)
  expect(h.settings().compaction).toEqual({ tail_turns: 3, ahead_idle: false })
  expect(await runAutomation(parsed("compaction", "set", "idle", "on"), h.deps)).toBe(0)
  expect(h.settings().features).toEqual({ idle_compact: true })
  expect(await runAutomation(parsed("compaction", "reset"), h.deps)).toBe(0)
  expect(h.settings().compaction).toBeUndefined()
  expect(h.settings().features).toEqual({})
})

test("a value out of range is refused before anything is saved, and a bad word prints the usage", async () => {
  const h = daemon({})
  expect(await runAutomation(parsed("compaction", "set", "ahead_start", "100"), h.deps)).toBe(64)
  expect(h.err.join("")).toContain("ahead_start")
  expect(h.sent.map((command) => command.type)).toEqual(["settings.get"])
  const bad = parseAutomation(["compaction", "mode", "sometimes"])
  expect(bad.ok).toBe(false)
  if (bad.ok === false) expect(bad.message).toContain("mode ahead|classic|off")
  expect(parseAutomation(["compaction", "set", "ahead_idle", "maybe"])).toMatchObject({ ok: false, message: "ahead_idle needs on|off" })
})

test("the context figure says, muted, that a summary is being written or ready, and nothing otherwise", () => {
  expect(aheadSpans(undefined)).toEqual([])
  expect(aheadSpans("writing")).toEqual([{ text: " · summary…", fg: "muted" }])
  expect(aheadSpans("ready")).toEqual([{ text: " · summary ready", fg: "muted" }])
  const line = statusLineSpans({ stateLabel: "idle", state: "idle", model: "m", contextPercent: 93, contextAhead: "ready", glyphs: glyphs() } as Parameters<typeof statusLineSpans>[0], 120)
  expect(line.map((span) => span.text).join("")).toContain("93% · summary ready")
})
