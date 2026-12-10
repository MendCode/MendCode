import type { Tool } from "@mendcode/tools"

/** How many read-only calls of one model step run at the same time. */
export const MAX_PARALLEL_CALLS = 6

/** A call may join a parallel batch only when its tool declares `concurrent` and nothing about it can ask the user or change per call. */
export function runsConcurrently(tool: Tool | undefined): boolean {
  return tool?.concurrent === true && !tool.permissionFor && !tool.approval && !tool.approvalFor && !tool.individualApprovalFor && !tool.preApproved
}

/** The end (exclusive) of the run of concurrent calls that starts at `from`, at most `MAX_PARALLEL_CALLS` long. */
export function batchEnd<T>(calls: readonly T[], from: number, concurrent: (call: T) => boolean): number {
  let end = from
  while (end < calls.length && end - from < MAX_PARALLEL_CALLS && concurrent(calls[end]!)) end++
  return end
}

/**
 * Lets a call of a batch ask the user only after every earlier call of the batch has finished, so prompts come one at a time and in the model's order.
 * Returns the `ask` for the call at `index`; `earlier` are the promises of the calls before it.
 */
export function orderedAsk<A extends (...args: never[]) => Promise<unknown>>(ask: A, earlier: readonly Promise<unknown>[]): A {
  return (async (...args: Parameters<A>) => {
    await Promise.allSettled(earlier)
    return ask(...args)
  }) as A
}
