/** How long one stretch of work may hold the daemon's loop before the others get a turn. */
export const SLICE_MS = 8

const line: Array<() => void> = []
/** One waiting piece of work goes on per round of the loop, so what arrived meanwhile is answered between two of them. */
function advance() {
  line.shift()!()
  if (line.length) setImmediate(advance)
}
function turn(): Promise<void> {
  return new Promise((resolve) => { if (line.push(resolve) === 1) setImmediate(advance) })
}

/**
 * Awaited between the pieces of a long answer: gives the loop back once a slice is used up, and costs nothing until then.
 * Every long answer waits in the same line: eight terminals asking at once hold the loop one slice at a time, not eight in a row.
 */
export function pacer(sliceMs = SLICE_MS): () => Promise<void> | undefined {
  let since = line.length ? -Infinity : performance.now()
  return () => {
    if (performance.now() - since < sliceMs) return undefined
    return turn().then(() => { since = performance.now() })
  }
}
