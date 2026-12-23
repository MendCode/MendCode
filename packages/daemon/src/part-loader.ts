/**
 * A part of the daemon that loads with its first use. A load that fails is reported once and forgotten, so the next use tries again
 * instead of finding the part off for as long as the daemon runs.
 */
export function createPartLoader({ load, failed }: { load: () => Promise<void>; failed: (error: unknown) => void }) {
  let pending: Promise<boolean> | undefined
  return {
    /** Loading, or loaded. */
    started: () => pending !== undefined,
    /** Whether the part is there, once its load ended; uses that wait for one load go on in the order they came. */
    ready: () => (pending ??= load().then(() => true, (error: unknown) => {
      pending = undefined
      failed(error)
      return false
    })),
  }
}
