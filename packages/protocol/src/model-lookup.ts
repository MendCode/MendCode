/**
 * Looking a model up in a catalog by the id a person may give. Zod-free: thin clients import it through
 * "@mendcode/protocol/wire". Only the fields the lookup reads are required, so `ModelInfo` and lighter rows both fit.
 */
import { modelRef, PINNED_CLAUDE } from "./model-context"

type Row = { id: string; name?: string | undefined; provider?: string | undefined; engine?: string | undefined; resolved?: string | undefined }

/** Request intent, not a receipt. Provider-less native catalog rows are ChatGPT. */
export function fastFor(settings: { fastGpt?: boolean | undefined; serviceTier?: string | undefined }, model: { id: string; engine?: string | undefined; provider?: string | undefined; noPriority?: boolean | undefined }, session?: boolean, tier?: unknown): boolean {
  const local = session ?? settings.serviceTier === "fast"
  if (model.engine === "claude") return local && claudeFastModel(model.id)
  if (!/^(?:(?:openai|chatgpt|codex):)?(?:gpt|codex)(?:-|$)/i.test(model.id)) return false
  if (model.engine === "codex") return !!settings.fastGpt || local
  if (model.noPriority || (model.engine && model.engine !== "native") || (model.provider && model.provider !== "openai" && model.provider !== "chatgpt")) return false
  return !!settings.fastGpt || (tier === undefined ? local : tier === "priority" || tier === "fast")
}

export function taskMode(run?: { model: string; engine?: string; fast?: boolean | undefined }): string {
  return run ? ` · model: ${run.model} · ${run.fast && (run.engine === "native" || run.engine === "codex") ? "fast requested, unconfirmed" : `fast: ${run.fast ? "on" : "off"}`}` : ""
}

/**
 * The catalog entry for `id`: the entry with that id, else a pinned version of a Claude Code family alias. The catalog
 * lists `claude-haiku` (Claude Code's own alias, always its newest of the family); `claude-haiku-5-5` or
 * `claude-haiku-4-5-20251001` is that family pinned to one model, which `claude --model` takes as it is. The pinned
 * entry is the alias's with the full id and a name that says the version. No table of versions: whether the model
 * exists is Claude Code's answer on the first turn. Anything else (`claude-nonsense`, `claude-haiku-fast`) is unknown.
 * The reference `mendcode models` prints (`claude/claude-opus`, `chatgpt/gpt-6-luna`) is the model it names, entry and id.
 */
export function findModel<T extends Row>(models: readonly T[], id: string): T | undefined {
  const exact = models.find((model) => model.id === id) ?? (id.includes("/") ? models.find((model) => modelRef(model) === id) : undefined)
  if (exact) return exact
  const pinned = PINNED_CLAUDE.exec(id)
  const alias = pinned ? models.find((model) => model.engine === "claude" && model.id === pinned[1]) : undefined
  if (!pinned || !alias) return undefined
  const [head, ...tags] = (alias.name ?? alias.id).split(" · ")
  const shown = `${head} ${pinned[2]}${pinned[3] ? `.${pinned[3]}` : ""}${pinned[4] ? ` (${pinned[4]})` : ""}`
  const { resolved: _resolved, ...rest } = alias
  return { ...rest, id, name: [shown, ...tags].join(" · ") } as T
}

/**
 * Whether Claude Code's fast mode exists for a model: Opus 5.5, Opus 5 and Opus 4.8 (code.claude.com/docs/en/fast-mode), and the
 * `opus` alias, which is the latest Opus. A pinned date (`-20260101`) keeps the version it pins.
 */
export function claudeFastModel(model: string | undefined): boolean {
  return /^(claude-)?opus(-5|-5-5|-4-8)?(-\d{8})?$/.test(model ?? "")
}
