import { afterEach, expect, test } from "bun:test"
import net from "node:net"
import { loopbackMentions, loopbackPort, loopbackPorts, rewriteLoopback } from "@mendcode/protocol/loopback"
import { createHubPorts } from "../src/sync/hub-ports"

const cleanups: Array<() => void> = []
afterEach(() => { for (const fn of cleanups.splice(0).reverse()) fn() })
const session = "ses_x" as never

/** A TCP server on the loopback that runs `onConnection`; answers its port. */
function server(onConnection: (socket: net.Socket) => void): Promise<number> {
  return new Promise((resolve) => {
    // The hub cuts connections on purpose in these tests: the server's side then ends with ECONNRESET, as a dev server's would.
    const listener = net.createServer((socket) => { socket.on("error", () => {}); onConnection(socket) })
    cleanups.push(() => listener.close())
    listener.listen(0, "127.0.0.1", () => resolve((listener.address() as net.AddressInfo).port))
  })
}
const b64 = (text: string) => Buffer.from(text).toString("base64")

test("a loopback address with a port is read from a link or from text, and only the loopback is", () => {
  expect(loopbackPort("http://localhost:5173/app")).toBe(5173)
  expect(loopbackPort("https://127.0.0.1:8443")).toBe(8443)
  expect(loopbackPort("http://[::1]:3000/")).toBe(3000)
  expect(loopbackPort("http://0.0.0.0:4000")).toBe(4000)
  for (const other of ["http://localhost/", "http://localhost.evil.com:80/", "http://example.com:5173/", "http://10.0.0.5:5173/", "http://localhost:99999/", "ftp://localhost:21/", "http://127.0.0.1.nip.io:80/"]) expect(loopbackPort(other)).toBeUndefined()
  expect(loopbackPort("http://localhost:3000@evil.example/")).toBeUndefined()
  expect(rewriteLoopback("http://localhost:3000@evil.example/", 6000)).toBe("http://localhost:3000@evil.example/")
  expect(loopbackPort("http://localhost:3000?x=1")).toBe(3000)
  expect(loopbackPort("http://localhost:3000")).toBe(3000)
  expect(loopbackPorts("Local: http://localhost:5173/, also 127.0.0.1:3000 and [::1]:3000; not mylocalhost:9, nor localhost:70000")).toEqual([5173, 3000])
  expect(loopbackMentions("listening on localhost:8080", 8080)).toBe(true)
  expect(loopbackMentions("listening on localhost:8080", 80)).toBe(false)
  expect(rewriteLoopback("http://0.0.0.0:5173/a?b=1#c", 6000)).toBe("http://localhost:6000/a?b=1#c")
  expect(rewriteLoopback("https://[::1]:5173", 6000)).toBe("https://localhost:6000")
})

test("a stream carries bytes both ways and reports the end of the server's side", async () => {
  const port = await server((socket) => { socket.on("data", (data) => { socket.write(`echo:${data}`); socket.end() }) })
  const hub = createHubPorts({ now: Date.now })
  cleanups.push(() => hub.stop())
  const { stream } = await hub.open("laptop", { sessionId: session, port })
  await hub.write("laptop", { stream, data: b64("ping") })
  let text = ""
  for (let tries = 0; tries < 5; tries++) {
    const answer = await hub.read("laptop", { waitMs: 500 })
    for (const item of answer.streams) if (item.data) text += Buffer.from(item.data, "base64").toString()
    if (answer.streams.some((item) => item.closed)) break
  }
  expect(text).toBe("echo:ping")
  expect(hub.count()).toBe(0)
})

test("a stream belongs to the device that opened it: another device cannot write, close or read it", async () => {
  const port = await server(() => {})
  const hub = createHubPorts({ now: Date.now })
  cleanups.push(() => hub.stop())
  const { stream } = await hub.open("laptop", { sessionId: session, port })
  await expect(hub.write("intruder", { stream, data: b64("x") })).rejects.toThrow("no such stream")
  expect(hub.close("intruder", { stream })).toEqual({ ok: true })
  expect(hub.count()).toBe(1)
  expect(await hub.read("intruder", { waitMs: 0 })).toEqual({ streams: [] })
  hub.dropDevice("laptop")
  expect(hub.count()).toBe(0)
})

test("a port nothing listens on is refused, and one device cannot hold more than its share of streams", async () => {
  const quiet = await new Promise<number>((resolve) => { const probe = net.createServer(); probe.listen(0, "127.0.0.1", () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)) }) })
  const hub = createHubPorts({ now: Date.now })
  cleanups.push(() => hub.stop())
  await expect(hub.open("laptop", { sessionId: session, port: quiet })).rejects.toThrow("nothing listens")
  const port = await server(() => {})
  for (let i = 0; i < 32; i++) await hub.open("laptop", { sessionId: session, port })
  await expect(hub.open("laptop", { sessionId: session, port })).rejects.toThrow("too many")
  // Another device still has room.
  await hub.open("phone", { sessionId: session, port })
})

test("a chunk that is empty or larger than the wire carries is refused", async () => {
  const port = await server(() => {})
  const hub = createHubPorts({ now: Date.now })
  cleanups.push(() => hub.stop())
  const { stream } = await hub.open("laptop", { sessionId: session, port })
  await expect(hub.write("laptop", { stream, data: "" })).rejects.toThrow("empty or too large")
  await expect(hub.write("laptop", { stream, data: Buffer.alloc(49 * 1024).toString("base64") })).rejects.toThrow("empty or too large")
})

test("a device that does not read is cut once its unread bytes pass the cap, instead of buffering without end", async () => {
  const chunk = Buffer.alloc(1024 * 1024, 1)
  const port = await server((socket) => { for (let i = 0; i < 12; i++) socket.write(chunk) })
  const hub = createHubPorts({ now: Date.now })
  cleanups.push(() => hub.stop())
  const { stream } = await hub.open("laptop", { sessionId: session, port })
  await Bun.sleep(300)
  let total = 0
  let closed = false
  for (let tries = 0; tries < 200 && !closed; tries++) {
    const answer = await hub.read("laptop", { waitMs: 100 })
    for (const item of answer.streams) { if (item.data) total += Buffer.from(item.data, "base64").length; if (item.closed) closed = true }
  }
  expect(closed).toBe(true)
  // It was cut before everything arrived: the cap is 8 MiB of the 12 the server sent.
  expect(total).toBeLessThan(12 * 1024 * 1024)
  expect(stream).toBeTruthy()
})

test("a device that opens many streams at once never holds more than its share", async () => {
  const hub = createHubPorts({ now: Date.now, dial: async () => { await Bun.sleep(20); return new net.Socket() } })
  cleanups.push(() => hub.stop())
  const results = await Promise.allSettled(Array.from({ length: 40 }, () => hub.open("laptop", { sessionId: session, port: 1 })))
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(32)
  expect(hub.count()).toBe(32)
})
