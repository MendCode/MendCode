import { stderrLog } from "./logging"
import { createHash } from "node:crypto"
import { MAX_SYNC_BLOB_CHUNK_BYTES, type SessionEvent, type SyncBlobPutInput } from "@mendcode/protocol"
import type { Store } from "@mendcode/store"
import { ProjectRestError } from "./project-git"

/** Blobs mid-upload, at most this many at once (the oldest is dropped). */
const MAX_STAGED_BLOBS = 4
type Put = import("zod").infer<typeof SyncBlobPutInput>

type Reader = Pick<Store, "readBlob" | "hasBlob" | "originalBlobBytes" | "blobStored">

function available(store: Reader, sha256: string) {
  if (!store.hasBlob(sha256)) return undefined
  try { return store.readBlob(sha256) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    stderrLog("warn", `[STORE]: unreadable blob ${sha256.slice(0, 12)} omitted from sync`)
    return undefined
  }
}

/** Never change a content address. A PNG packed before sync was enabled may only exist locally. */
export function transferable(store: Reader, ref: { sha256: string; bytes: number; mime: string }) {
  try { return store.originalBlobBytes(ref.sha256) === undefined || store.blobStored(ref.sha256, ref.bytes, true) }
  catch { stderrLog("warn", `[STORE]: unreadable image ${ref.sha256.slice(0, 12)} omitted from sync`); return false }
}

/**
 * An event as it leaves this machine: an older MendCode of the same protocol version refuses a whole batch over a key it does not know,
 * and the service tiers only serve the machine that recorded them.
 */
export function withoutTiers(event: SessionEvent): SessionEvent {
  if (event.type !== "usage.recorded" || !event.tiers) return event
  const { tiers: _, ...known } = event
  return known
}

export function syncEvents(store: Reader, events: readonly SessionEvent[]): SessionEvent[] {
  const keep = (ref: { sha256: string; bytes: number; mime: string }) => transferable(store, ref)
  return events.map((event) => {
    if (event.type === "usage.recorded") return withoutTiers(event)
    if (event.type === "queue.added") return { ...event, attachments: event.attachments.filter(keep) }
    if (event.type === "message.revised") {
      const snapshot = { ...event.snapshot }
      if (snapshot.blob && !keep(snapshot.blob)) delete snapshot.blob
      if (snapshot.attachments) snapshot.attachments = snapshot.attachments.filter(keep)
      return { ...event, snapshot }
    }
    if (event.type !== "item.completed" || (!event.blob && !event.attachments)) return event
    const copy = { ...event }
    if (copy.blob && !keep(copy.blob)) delete copy.blob
    if (copy.attachments) copy.attachments = copy.attachments.filter(keep)
    return copy
  })
}

/**
 * Chunked blob upload for sync (REST replay and daemon-to-daemon sync): chunks of at most 128 KiB arrive in order, staged in
 * memory and bounded, and the last one checks the hash before the blob is stored. Callers are serialized, so no locking.
 */
export function createBlobStaging(store: Reader & Pick<Store, "putBlob">) {
  const staging = new Map<string, { bytes: number; mime: string; chunks: Buffer[]; received: number }>()
  const fail = (code: ConstructorParameters<typeof ProjectRestError>[0], message: string): never => { throw new ProjectRestError(code, message) }
  const stored = (sha256: string, bytes: number) => store.blobStored(sha256, bytes, true)
  // The one body being read in parts, verified once; dropped with its last part.
  let sending: { sha256: string; body: Buffer } | undefined
  return {
    stored,
    events: (events: readonly SessionEvent[]) => syncEvents(store, events),
    async read(request: { sha256: string; offset: number }, info: (sha256: string) => { mime: string; bytes: number } | undefined) {
      const { sha256, offset } = request
      const metadata = info(sha256)
      if (!metadata) return undefined
      let body = sending?.sha256 === sha256 && sending.body.length === metadata.bytes && store.hasBlob(sha256) ? sending.body : undefined
      if (!body) {
        if (!transferable(store, { sha256, ...metadata })) return undefined
        body = available(store, sha256)
        if (!body) return undefined
        if (createHash("sha256").update(body).digest("hex") !== sha256 || body.length !== metadata.bytes) {
          stderrLog("warn", `[STORE]: blob ${sha256.slice(0, 12)} omitted from sync: original SHA or size unavailable`)
          return undefined
        }
      }
      const { blobPart } = await import("./blob-reads")
      const part = blobPart(body, offset, MAX_SYNC_BLOB_CHUNK_BYTES)
      sending = part && offset + MAX_SYNC_BLOB_CHUNK_BYTES < body.length ? { sha256, body } : undefined
      return part ? { sha256, mime: metadata.mime, ...part } : null
    },
    put(request: Put) {
      const chunk = Buffer.from(request.data, "base64")
      if (!chunk.byteLength || chunk.byteLength > MAX_SYNC_BLOB_CHUNK_BYTES || chunk.toString("base64") !== request.data) fail("invalid_command", "Blob chunk is not valid base64 of at most 128 KiB")
      if (!staging.has(request.sha256) || request.offset === 0) {
        if (stored(request.sha256, request.bytes)) {
          staging.delete(request.sha256)
          return { sha256: request.sha256, bytes: request.bytes, received: request.bytes, stored: true }
        }
      }
      let entry = staging.get(request.sha256)
      if (request.offset === 0) {
        staging.delete(request.sha256)
        while (staging.size >= MAX_STAGED_BLOBS) staging.delete(staging.keys().next().value!)
        entry = { bytes: request.bytes, mime: request.mime, chunks: [], received: 0 }
        staging.set(request.sha256, entry)
      }
      if (!entry || entry.received !== request.offset || entry.bytes !== request.bytes) fail("busy", `Blob chunk out of order; expected offset ${entry?.received ?? 0}`)
      if (entry!.received + chunk.byteLength > entry!.bytes) fail("invalid_command", "Blob chunk exceeds the declared size")
      entry!.chunks.push(chunk)
      entry!.received += chunk.byteLength
      if (entry!.received < entry!.bytes) return { sha256: request.sha256, bytes: entry!.bytes, received: entry!.received, stored: false }
      staging.delete(request.sha256)
      const bytes = Buffer.concat(entry!.chunks)
      if (createHash("sha256").update(bytes).digest("hex") !== request.sha256) fail("invalid_command", "Blob content does not match its hash")
      store.putBlob(bytes, entry!.mime)
      if (!stored(request.sha256, entry!.bytes)) fail("invalid_command", "Stored blob failed SHA verification; retry with the original")
      return { sha256: request.sha256, bytes: entry!.bytes, received: entry!.received, stored: true }
    },
  }
}
