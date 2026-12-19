import net from "node:net"
import { randomUUID } from "node:crypto"
import { SYNC_PORT_CHUNK_BYTES, SYNC_PORT_QUEUE_BYTES, type SessionId } from "@mendcode/protocol"
import { SyncRefusal } from "./ingest"

/** Streams one device may hold open at once, and all devices together. */
const MAX_STREAMS_PER_DEVICE = 32
const MAX_STREAMS = 64
/** The most bytes one `port-read` answer carries (the wire frame holds 256 KiB, base64 included). */
const READ_REPLY_BYTES = 96 * 1024
/** Streams of a device that has not asked `port-read` for this long are closed: its forwards are gone. */
const DEVICE_GONE_MS = 45_000
const SWEEP_MS = 10_000
const DIAL_TIMEOUT_MS = 3_000

type Stream = {
  id: string
  holder: string
  sessionId: SessionId
  port: number
  socket: net.Socket
  /** Bytes the hub's side sent that no `port-read` took yet. */
  queue: Buffer[]
  queued: number
  ended: boolean
}
type ReadReply = { streams: Array<{ stream: string; data?: string; closed?: true }> }

/** Where the hub dials: its own loopback only, IPv4 first, then IPv6 (a dev server may listen on either). */
const LOOPBACK_HOSTS = ["127.0.0.1", "::1"] as const

function dial(port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const attempt = (index: number) => {
      const socket = net.connect({ host: LOOPBACK_HOSTS[index]!, port })
      socket.setNoDelay(true)
      const timer = setTimeout(() => socket.destroy(new Error("timed out")), DIAL_TIMEOUT_MS)
      ;(timer as { unref?(): void }).unref?.()
      socket.once("connect", () => { clearTimeout(timer); socket.removeAllListeners("error"); resolve(socket) })
      socket.once("error", () => {
        clearTimeout(timer)
        socket.destroy()
        if (index + 1 < LOOPBACK_HOSTS.length) attempt(index + 1)
        else reject(new SyncRefusal("invalid", `nothing listens on port ${port} of this machine's loopback`))
      })
    }
    attempt(0)
  })
}

/**
 * The hub's half of a port forward (docs/sync.md, "Ports of a hub chat"): a bounded set of TCP streams the hub dials to its own loopback for a
 * device that asked over its authenticated connection. It opens no listener. Loaded by the first `port-open`; with no stream open it holds no timer.
 * A stream whose unread bytes pass `SYNC_PORT_QUEUE_BYTES` (a device that does not keep up) is closed rather than buffered without end.
 */
export function createHubPorts(options: { now(): number; dial?(port: number): Promise<net.Socket> }) {
  const streams = new Map<string, Stream>()
  /** The device's pending `port-read`, and when it last asked. */
  const readers = new Map<string, { wake(): void }>()
  const lastRead = new Map<string, number>()
  let sweeper: ReturnType<typeof setInterval> | undefined
  const connect = options.dial ?? dial

  const wake = (holder: string) => readers.get(holder)?.wake()
  function drop(stream: Stream) {
    streams.delete(stream.id)
    try { stream.socket.destroy() } catch {}
    if (!streams.size && sweeper) { clearInterval(sweeper); sweeper = undefined }
  }
  function startSweeper() {
    if (sweeper) return
    sweeper = setInterval(() => {
      for (const stream of [...streams.values()]) {
        if (readers.has(stream.holder)) continue
        if (options.now() - (lastRead.get(stream.holder) ?? 0) > DEVICE_GONE_MS) drop(stream)
      }
    }, SWEEP_MS)
    ;(sweeper as { unref?(): void }).unref?.()
  }
  const own = (holder: string, id: string): Stream => {
    const stream = streams.get(id)
    if (!stream || stream.holder !== holder) throw new SyncRefusal("invalid", "no such stream")
    return stream
  }

  return {
    async open(holder: string, input: { sessionId: SessionId; port: number }) {
      const mine = [...streams.values()].filter((stream) => stream.holder === holder).length
      if (mine >= MAX_STREAMS_PER_DEVICE || streams.size >= MAX_STREAMS) throw new SyncRefusal("busy", "too many forwarded connections are open; close one first")
      const socket = await connect(input.port)
      // Another request may have filled the room while this one dialed.
      if (streams.size >= MAX_STREAMS || [...streams.values()].filter((stream) => stream.holder === holder).length >= MAX_STREAMS_PER_DEVICE) { socket.destroy(); throw new SyncRefusal("busy", "too many forwarded connections are open; close one first") }
      const stream: Stream = { id: randomUUID().slice(0, 12), holder, sessionId: input.sessionId, port: input.port, socket, queue: [], queued: 0, ended: false }
      streams.set(stream.id, stream)
      lastRead.set(holder, options.now())
      startSweeper()
      socket.on("data", (chunk: Buffer) => {
        if (stream.queued + chunk.length > SYNC_PORT_QUEUE_BYTES) { stream.queue = []; stream.queued = 0; stream.ended = true; socket.destroy(); wake(holder); return }
        stream.queue.push(chunk)
        stream.queued += chunk.length
        wake(holder)
      })
      const end = () => { stream.ended = true; wake(holder) }
      socket.on("end", end)
      socket.on("close", end)
      socket.on("error", end)
      return { stream: stream.id }
    },
    /** Bytes from the device into the stream; answers once the socket took them, so a slow server slows the sender. */
    async write(holder: string, input: { stream: string; data: string }) {
      const stream = own(holder, input.stream)
      if (stream.ended) throw new SyncRefusal("invalid", "the stream is closed")
      const bytes = Buffer.from(input.data, "base64")
      if (!bytes.length || bytes.length > SYNC_PORT_CHUNK_BYTES) throw new SyncRefusal("invalid", "a chunk is empty or too large")
      if (!stream.socket.write(bytes)) await new Promise<void>((resolve) => { const done = () => { stream.socket.off("drain", done); stream.socket.off("close", done); resolve() }; stream.socket.once("drain", done); stream.socket.once("close", done) })
      return { ok: true }
    },
    /** The device sends nothing more; what the server still answers is read as before. */
    end(holder: string, input: { stream: string }) {
      const stream = own(holder, input.stream)
      if (!stream.ended) stream.socket.end()
      return { ok: true }
    },
    close(holder: string, input: { stream: string }) {
      const stream = streams.get(input.stream)
      if (stream && stream.holder === holder) drop(stream)
      return { ok: true }
    },
    /** What the hub's side of the device's streams sent, or an empty answer after `waitMs`; a newer ask of the same device ends the older one. */
    async read(holder: string, input: { waitMs: number }, gone?: AbortSignal): Promise<ReadReply> {
      lastRead.set(holder, options.now())
      readers.get(holder)?.wake()
      const collect = (): ReadReply => {
        const out: ReadReply["streams"] = []
        let room = READ_REPLY_BYTES
        for (const stream of [...streams.values()]) {
          if (stream.holder !== holder) continue
          if (stream.queue.length && room > 0) {
            const taken: Buffer[] = []
            let size = 0
            while (stream.queue.length && size < room) {
              const next = stream.queue[0]!
              if (size + next.length <= room) { taken.push(stream.queue.shift()!); size += next.length; continue }
              // A chunk larger than the room left is split, so one answer stays inside a frame.
              taken.push(next.subarray(0, room - size)); stream.queue[0] = next.subarray(room - size); size = room
            }
            stream.queued -= size
            room -= size
            out.push({ stream: stream.id, data: Buffer.concat(taken).toString("base64") })
          } else if (stream.ended && !stream.queue.length) {
            out.push({ stream: stream.id, closed: true })
            drop(stream)
          }
        }
        return { streams: out }
      }
      const ready = collect()
      if (ready.streams.length || input.waitMs <= 0 || gone?.aborted) return ready
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, input.waitMs)
        function done() { clearTimeout(timer); if (readers.get(holder) === entry) readers.delete(holder); resolve() }
        const entry = { wake: done }
        readers.set(holder, entry)
        gone?.addEventListener("abort", done, { once: true })
      })
      lastRead.set(holder, options.now())
      return collect()
    },
    /** A device is gone (its connection ended): every stream it held ends. */
    dropDevice(holder: string) {
      for (const stream of [...streams.values()]) if (stream.holder === holder) drop(stream)
      readers.get(holder)?.wake()
      lastRead.delete(holder)
    },
    count: () => streams.size,
    stop() { for (const stream of [...streams.values()]) drop(stream); for (const entry of [...readers.values()]) entry.wake() },
  }
}
export type HubPorts = ReturnType<typeof createHubPorts>
