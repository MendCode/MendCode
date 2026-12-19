import type { Tool } from "@mendcode/tools"

/** How many read-only calls of one model step run at the same time. */
export const MAX_PARALLEL_CALLS = 6

/**
 * A call may join a parallel batch only when its tool declares `concurrent` and nothing about it can ask the user. A tool whose permission depends on
 * its arguments (`webfetch`: a page is a read, a PDF or a clone runs a program) joins with the calls that are reads.
 */
export function runsConcurrently(tool: Tool | undefined, args?: unknown): boolean {
  if (tool?.concurrent !== true || tool.approval || tool.approvalFor || tool.individualApprovalFor || tool.preApproved) return false
  if (!tool.permissionFor) return true
  const parsed = tool.args.safeParse(args)
  return parsed.success && tool.permissionFor(parsed.data as never) === "read"
}

/** The end (exclusive) of the run of concurrent calls that starts at `from`, at most `MAX_PARALLEL_CALLS` long. */
export function batchEnd<T>(calls: readonly T[], from: number, concurrent: (call: T) => boolean): number {
  let end = from
  while (end < calls.length && end - from < MAX_PARALLEL_CALLS && concurrent(calls[end]!)) end++
  return end
}

/**
 * Lets a call of a batch ask the user only after every earlier call of the batch has finished, so prompts come one at a time and in the model's order.
 * Returns the `ask` for the call at `index`; `earlier` are the promises of the calls before it. Once `ended` is aborted (an earlier call was denied and
 * the turn ends) nothing is asked: the answer is `abandoned`.
 */
export function orderedAsk<A extends (...args: never[]) => Promise<unknown>>(ask: A, earlier: readonly Promise<unknown>[], ended?: AbortSignal): A {
  return (async (...args: Parameters<A>) => {
    await Promise.allSettled(earlier)
    if (ended?.aborted) return { kind: "abandoned" }
    return ask(...args)
  }) as A
}
