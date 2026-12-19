import { createHash } from "node:crypto"
import type { ModelMessage } from "./provider"

/**
 * Long work over a whole history (a compaction reads, hashes, renders and redacts all of it) runs in slices of about this many
 * milliseconds. With the daemon inside the terminal (solo mode) the same thread draws the screen and reads the keys, so a slice
 * is as long as a key's echo may wait.
 */
export const SLICE_MS = 8

/** Lets the event loop turn (a key, a frame, a socket) before the next slice. */
export const breathe = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

/** A check to call between units of work: it pauses once the current slice has run `SLICE_MS`, and is free otherwise. */
export function slicer(pause: () => Promise<void> = breathe, sliceMs = SLICE_MS) {
  let started = performance.now()
  return async () => {
    if (performance.now() - started < sliceMs) return
    await pause()
    started = performance.now()
  }
}

/** `fingerprint(messages)` (the SHA-256 of their JSON array) computed a message at a time, pausing between slices: the same digest. */
export async function historyFingerprint(messages: readonly ModelMessage[], pause: () => Promise<void> = breathe): Promise<string> {
  const hash = createHash("sha256").update("[")
  const next = slicer(pause)
  for (let i = 0; i < messages.length; i++) {
    hash.update(i ? `,${JSON.stringify(messages[i]) ?? "null"}` : JSON.stringify(messages[i]) ?? "null")
    await next()
  }
  return hash.update("]").digest("hex")
}
