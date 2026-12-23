/**
 * A part of the daemon that loads with its first use. What uses it meanwhile waits and runs in the order it came, before anything newer.
 * A load that fails is reported once and forgotten, so the next use tries again instead of finding the part off for as long as the daemon runs.
 */
export function createPartLoader({ load, failed }: { load: () => Promise<void>; failed: (error: unknown) => void }) {
  let there = false
  let waiting: Array<() => void> | undefined
  return {
    /** Loading, or loaded. */
    started: () => there || waiting !== undefined,
    run(use: () => void): void {
      if (there) return use()
      if (waiting) return void waiting.push(use)
      const uses = waiting = [use]
      void load().then(() => {
        // One use may bring another: it joins the end of this same list.
        for (const next of uses) try { next() } catch (error) { failed(error) }
        there = true
        waiting = undefined
      }, (error: unknown) => {
        waiting = undefined
        failed(error)
      })
    },
  }
}
