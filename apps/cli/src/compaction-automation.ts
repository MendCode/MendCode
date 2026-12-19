import { DEFAULT_AHEAD_MAX_TURNS, DEFAULT_AHEAD_START_PERCENT, DEFAULT_AHEAD_SWAP_PERCENT, compactionMode, featureOn } from "@mendcode/protocol/wire"
import { CompactionConfig, type Settings } from "@mendcode/protocol"
import type { AutomationDeps } from "./automation"
import type { CompactionAutomation } from "./compaction-args"

/** The settings `mendcode compaction` shows, in force, with where each value comes from. */
export function compactionText(settings: Settings): string {
  const config = settings.compaction ?? {}
  const value = (set: number | boolean | undefined, fallback: string, unit = "") => set === undefined ? `${fallback}${unit} (default)` : typeof set === "boolean" ? (set ? "on" : "off") : `${set}${unit}`
  const mode = compactionMode(config)
  return [
    `mode             ${mode}${config.mode === undefined && config.auto === undefined ? " (default)" : ""}`,
    `ahead_start      ${value(config.ahead_start, String(DEFAULT_AHEAD_START_PERCENT), "%")} of the compaction point`,
    `ahead_swap       ${value(config.ahead_swap, String(DEFAULT_AHEAD_SWAP_PERCENT), "%")} of the compaction point`,
    `ahead_idle       ${value(config.ahead_idle, "on")}`,
    `ahead_max_turns  ${value(config.ahead_max_turns, String(DEFAULT_AHEAD_MAX_TURNS))}`,
    `tail_turns       ${value(config.tail_turns, "2")}`,
    `idle             ${featureOn(settings, "idle_compact") ? "on" : "off"} (feature idle_compact)`,
    `prompt           COMPACTION.md (project over user) when present, else the packaged one`,
  ].join("\n") + "\n"
}

const withoutIdle = (settings: Settings) => Object.fromEntries(Object.entries(settings.features ?? {}).filter(([id]) => id !== "idle_compact"))

export function createCompactionAutomation(ctx: Pick<AutomationDeps, "client"> & { result(data: Record<string, unknown>, human: string): number; fail(message: string, exit?: number, code?: string): number }) {
  return async (command: CompactionAutomation) => {
    const read = await ctx.client.send({ type: "settings.get" })
    if (!read.ok) return ctx.fail(read.error.message, 1, read.error.code)
    const settings = (read.result as { settings: Settings }).settings
    if (command.operation === "status") return ctx.result({ compaction: settings.compaction ?? {}, idle: featureOn(settings, "idle_compact") }, compactionText(settings))
    let patch: Record<string, unknown>
    if (command.operation === "set" && command.key === "idle") patch = { features: { ...settings.features, idle_compact: command.value } }
    else if (command.operation === "reset" && command.key === "idle") patch = { features: withoutIdle(settings) }
    else {
      const next: Record<string, unknown> = { ...settings.compaction }
      if (command.operation === "mode") {
        // `auto: false` is the older spelling of off: the mode chosen here replaces it.
        delete next.auto
        if (command.mode === "ahead") delete next.mode
        else next.mode = command.mode
      } else if (command.operation === "set") next[command.key] = command.value
      else if (command.key) delete next[command.key]
      else for (const key of ["mode", "auto", "ahead_start", "ahead_swap", "ahead_idle", "ahead_max_turns", "tail_turns"]) delete next[key]
      const checked = CompactionConfig.safeParse(next)
      if (!checked.success) return ctx.fail(`[COMPACTION]: ${checked.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`, 64, "invalid_value")
      patch = { compaction: Object.keys(checked.data).length ? checked.data : null }
      if (command.operation === "reset" && !command.key) patch.features = withoutIdle(settings)
    }
    const saved = await ctx.client.send({ type: "settings.set", patch })
    if (!saved.ok) return ctx.fail(saved.error.message, 1, saved.error.code)
    const now = (saved.result as { settings?: Settings } | undefined)?.settings ?? settings
    return ctx.result({ compaction: now.compaction ?? {}, idle: featureOn(now, "idle_compact") }, compactionText(now))
  }
}
