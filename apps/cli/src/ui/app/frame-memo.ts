/**
 * The last value built for a key. A part of the frame that a streamed delta leaves as it was (the top bar, the footer) is built
 * again only when what it shows changed; the key is everything it reads.
 */
export function keepLast<T>(): (key: string, build: () => T) => T {
  let kept: { key: string; value: T } | undefined
  return (key, build) => {
    if (kept?.key === key) return kept.value
    const value = build()
    kept = { key, value }
    return value
  }
}
