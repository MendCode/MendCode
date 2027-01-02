/** BlobRef.bytes describes the original. Only the decoded body determines offsets, EOF and HTTP length. */
export function blobPart(body: Buffer, offset: number, limit: number) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > body.length) return undefined
  const chunk = body.subarray(offset, offset + limit)
  return { bytes: body.length, offset, data: chunk.toString("base64"), done: offset + chunk.length === body.length }
}

/**
 * The blobs `attachment.read` is serving chunk by chunk, held between chunks: a 4 MB screenshot is about 40 chunks, and reading
 * (and, with privacy on, unsealing) the whole file again for each one cost more than sending it. A blob leaves when its last chunk
 * is served, when more than `keep` are being read at once, or `ttlMs` after its last chunk was asked for.
 */
export function createBlobReads({ read, keep = 3, ttlMs = 3_000 }: { read(sha256: string): Buffer; keep?: number; ttlMs?: number }) {
  const held = new Map<string, { bytes: Buffer; timer: ReturnType<typeof setTimeout> }>()

  function drop(sha256: string) {
    const entry = held.get(sha256)
    if (!entry) return
    clearTimeout(entry.timer)
    held.delete(sha256)
  }

  return {
    /** A restored image can be either longer or shorter than the attachment in the event. */
    async partAsync(sha256: string, offset: number, limit: number, load: (sha: string) => Promise<Buffer>) {
      return this.part(sha256, offset, limit, held.get(sha256)?.bytes ?? await load(sha256))
    },
    part(sha256: string, offset: number, limit: number, body = held.get(sha256)?.bytes ?? read(sha256)) {
      const part = blobPart(body, offset, limit)
      drop(sha256)
      if (part && !part.done && keep > 0) {
        const timer = setTimeout(() => drop(sha256), ttlMs)
        timer.unref?.()
        held.set(sha256, { bytes: body, timer })
        while (held.size > keep) drop(held.keys().next().value!)
      }
      return part
    },
    get size() {
      return held.size
    },
  }
}

export type BlobReads = ReturnType<typeof createBlobReads>
