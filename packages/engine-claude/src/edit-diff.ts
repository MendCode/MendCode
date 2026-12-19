import { readFileSync, statSync } from "node:fs"
import path from "node:path"

/**
 * The diff of a Claude Code edit built from its call, for results that carry none: a sub-agent's (Claude Code sends no
 * `tool_use_result` for them) or a main-agent result without `structuredPatch`. The text has the shape MendCode's own edit tool
 * returns (a `@@ -a,b +c,d @@` hunk with unchanged lines around the change), so the card draws it as it draws a native edit.
 */

/** Unchanged lines kept on each side of the change, as MendCode's edit tool keeps for its card (`DIFF_CONTEXT_LINES`). */
const CONTEXT_LINES = 6
/** At most this much of one edit's diff is kept in its event, as MendCode's own tool output (`OUTPUT_LIMITS`). */
const MAX_PATCH_BYTES = 50_000
const MAX_PATCH_LINES = 2_000
/** A larger file is not read to place the change; its diff goes without line numbers. */
const MAX_EDITED_FILE_BYTES = 1024 * 1024
/** The header of a hunk whose place in the file is not known: the card draws its lines without numbers. */
export const UNPLACED_HUNK = "@@ -? +? @@"

export type ClaudeEdit = { oldText: string; newText: string; all: boolean }
export type ClaudeEditCall = { path: string; edits: ClaudeEdit[] }

/** The edits of an `Edit` or `MultiEdit` call; undefined for any other call or a call whose input is not an edit. */
export function claudeEditCall(name: string | undefined, args: Record<string, any> | undefined): ClaudeEditCall | undefined {
  if (!args || typeof args.file_path !== "string") return undefined
  const one = (edit: any): ClaudeEdit | undefined =>
    edit && typeof edit.old_string === "string" && typeof edit.new_string === "string" ? { oldText: edit.old_string, newText: edit.new_string, all: edit.replace_all === true } : undefined
  const edits = name === "Edit" ? [one(args)] : name === "MultiEdit" && Array.isArray(args.edits) ? args.edits.map(one) : []
  if (!edits.length || edits.some((edit: ClaudeEdit | undefined) => !edit)) return undefined
  return { path: args.file_path, edits: edits as ClaudeEdit[] }
}

/** An edited file's text as it is now, to place the change in it; undefined when it is not absolute, too large or unreadable. */
export function readEditedFile(file: string): string | undefined {
  if (!path.isAbsolute(file)) return undefined
  try {
    if (statSync(file).size > MAX_EDITED_FILE_BYTES) return undefined
    return readFileSync(file, "utf8")
  } catch {
    return undefined
  }
}

/**
 * Short unified-style diff, as MendCode's edit tool writes it (`renderDiff` in packages/tools): the changed line range with the
 * common lines trimmed and `context` unchanged lines kept before and after.
 */
export function unifiedDiff({ before, after, context = 0 }: { before: string; after: string; context?: number }): string {
  const a = before.split("\n")
  const b = after.split("\n")
  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++
  let suffix = 0
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++
  const removed = a.slice(prefix, a.length - suffix)
  const added = b.slice(prefix, b.length - suffix)
  const closing = a.length - suffix
  const room = closing < a.length && a.at(-1) === "" ? suffix - 1 : suffix
  const lead = Math.min(context, prefix)
  const trail = Math.max(0, Math.min(context, room))
  return [
    `@@ -${prefix - lead + 1},${removed.length + lead + trail} +${prefix - lead + 1},${added.length + lead + trail} @@`,
    ...a.slice(prefix - lead, prefix).map((line) => ` ${line}`),
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
    ...a.slice(closing, closing + trail).map((line) => ` ${line}`),
  ].join("\n")
}

/**
 * The file before the call, from its text after it: each edit undone, last first. Undefined when an edit cannot be placed for sure
 * (its new text is empty, appears more than once, or replaced every match).
 */
function textBefore(call: ClaudeEditCall, after: string): string | undefined {
  let text = after
  for (const edit of [...call.edits].reverse()) {
    if (edit.all || !edit.newText) return undefined
    const at = text.indexOf(edit.newText)
    if (at < 0 || text.indexOf(edit.newText, at + 1) >= 0) return undefined
    text = text.slice(0, at) + edit.oldText + text.slice(at + edit.newText.length)
  }
  return text
}

/** At most MAX_PATCH_LINES lines and MAX_PATCH_BYTES bytes of a diff, whole lines only. */
function bounded(patch: string): string {
  const lines = patch.split("\n")
  const kept: string[] = []
  let bytes = 0
  for (const line of lines) {
    bytes += Buffer.byteLength(line) + 1
    if (kept.length >= MAX_PATCH_LINES || bytes > MAX_PATCH_BYTES) break
    kept.push(line)
  }
  return kept.length < lines.length ? `${kept.join("\n")}\n[output truncated: ${lines.length - kept.length} more lines]` : patch
}

/**
 * The diff an edit call made. With the file's text after the call, the change is placed in it and drawn with its line numbers and
 * the lines around it; otherwise each edit is a hunk of its own old and new text, without numbers.
 */
export function claudeInputPatch(call: ClaudeEditCall, after: string | undefined): string {
  const before = after === undefined ? undefined : textBefore(call, after)
  if (after !== undefined && before !== undefined && before !== after) return bounded(unifiedDiff({ before, after, context: CONTEXT_LINES }))
  return bounded(call.edits.map((edit) => unifiedDiff({ before: edit.oldText, after: edit.newText }).replace(/^@@[^\n]*@@/, UNPLACED_HUNK)).join("\n"))
}
