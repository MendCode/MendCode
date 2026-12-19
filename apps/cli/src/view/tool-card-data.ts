import type { ToolData } from "@mendcode/extension-api/views"

/**
 * What a finished tool reported, as typed fields for the `tool.card` view (`ToolCardModel.data`): the call's raw `meta` is a bag of
 * whatever each tool put there; a view that wants the matches of a search or the status of a fetch reads these instead of guessing
 * key names. Only fields the tool really reported are present. Built per card, only when a card is drawn, from a few numbers.
 */

const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined)
const str = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined)

const KINDS: Readonly<Record<string, ToolData["kind"]>> = {
  read: "read",
  glob: "glob",
  grep: "grep",
  edit: "edit",
  write: "write",
  shell: "shell",
  webfetch: "web",
  web_search: "search",
  websearch: "search",
}

/** Drops the fields a tool did not report. */
function defined<K extends ToolData["kind"]>(fields: { kind: K } & Record<string, unknown>): Extract<ToolData, { kind: K }> {
  for (const key of Object.keys(fields)) if (fields[key] === undefined) delete fields[key]
  return fields as unknown as Extract<ToolData, { kind: K }>
}

export function toolDataOf({ kind, meta, pattern }: { kind: string; meta: Readonly<Record<string, unknown>> | undefined; pattern?: string | undefined }): ToolData | undefined {
  const known = KINDS[kind]
  if (!known || !meta) return undefined
  switch (known) {
    case "read":
      return defined({ kind: "read", path: str(meta.path), lines: num(meta.lines), entries: num(meta.entries), total: num(meta.total), mime: str(meta.mime), bytes: num(meta.bytes), files: num(meta.files), failed: num(meta.failed) })
    case "glob":
      return defined({ kind: "glob", pattern, matches: num(meta.matches) ?? 0, partial: meta.partial === true ? true : undefined, entries: num(meta.entries) })
    case "grep":
      return defined({ kind: "grep", pattern, matches: num(meta.matches) ?? 0 })
    case "edit":
      return defined({ kind: "edit", path: str(meta.path), replacements: num(meta.replacements), edits: num(meta.edits) })
    case "write":
      return defined({ kind: "write", path: str(meta.path), bytes: num(meta.bytes), created: typeof meta.created === "boolean" ? meta.created : undefined })
    case "shell":
      return defined({ kind: "shell", exitCode: num(meta.exitCode), durationMs: num(meta.durationMs), timedOut: meta.timedOut === true ? true : undefined, cancelled: meta.cancelled === true ? true : undefined, background: meta.background === true ? true : undefined })
    case "web":
      return defined({ kind: "web", status: num(meta.status), contentType: str(meta.contentType), bytes: num(meta.bytes), finalUrl: str(meta.finalUrl) })
    case "search":
      return defined({ kind: "search", provider: str(meta.provider), results: num(meta.results) })
  }
}

/** The `data` field of a card model, or nothing. */
export function toolDataField(kind: string, meta: Readonly<Record<string, unknown>>, pattern: string | undefined): { data: ToolData } | Record<string, never> {
  const data = toolDataOf({ kind, meta, pattern })
  return data ? { data } : {}
}
