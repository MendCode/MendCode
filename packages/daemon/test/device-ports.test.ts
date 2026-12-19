import { afterEach, expect, test } from "bun:test"
import net from "node:net"
import type { SessionId } from "@mendcode/protocol"
import { createDevicePorts } from "../src/sync/device-ports"
import { createHubPorts } from "../src/sync/hub-ports"

const cleanups: Array<() => void> = []
afterEach(() => { for (const fn of cleanups.splice(0).reverse()) fn() })
const chat = "ses_a" as SessionId
const refused = (message: string, code = "invalid_command") => ({ ok: false as const, error: { code, message } })

/** A device wired to a hub's ports without a network; `cut` ends every connection open now, and `gate` holds the hub's answers to an open. */
function pair() {
  const served = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("served") })
  cleanups.push(() => served.stop(true))
  const hub = createHubPorts({ now: Date.now })
  cleanups.push(() => hub.stop())
  let epoch = 0
  const control = { opens: 0, connects: 0, gate: undefined as Promise<void> | undefined, cut: () => { epoch++ } }
  const connect = async () => {
    const mine = epoch
    control.connects++
    return {
      async send({ input }: { input: Record<string, any> }) {
        if (mine !== epoch) return refused("[CLIENT]: connection closed", "internal")
        try {
          if (input.op === "port-open") { control.opens++; await control.gate }
          const result = input.op === "port-open" ? await hub.open("laptop", { sessionId: input.sessionId, port: served.port! })
            : input.op === "port-write" ? await hub.write("laptop", input as never)
              : input.op === "port-read" ? await hub.read("laptop", { ...input, waitMs: 50 } as never)
                : hub.close("laptop", input as never)
          return { ok: true as const, result: result as Record<string, unknown> }
        } catch (error) { return refused(error instanceof Error ? error.message : String(error)) }
      },
      close() {},
    }
  }
  const device = createDevicePorts({ hub: "hub", connect: connect as never, forwardable: () => true, named: () => [], log: () => {} })
  cleanups.push(() => device.stop())
  return { device, control }
}
const free = () => new Promise<number>((resolve) => { const probe = net.createServer(); probe.listen(0, "127.0.0.1", () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)) }) })
const get = async (port: number) => (await fetch(`http://127.0.0.1:${port}/`, { headers: { connection: "close" } })).text()

test("a forward works again after its connection to the hub ended", async () => {
  const { device, control } = pair()
  const { localPort } = await device.open({ sessionId: chat, port: await free() })
  expect(await get(localPort)).toBe("served")
  control.cut()
  expect(await get(localPort)).toBe("served")
  control.cut()
  // A new forward finds the connection gone too and opens another.
  const second = await device.open({ sessionId: "ses_b" as SessionId, port: await free() })
  expect(await get(second.localPort)).toBe("served")
}, 20_000)

test("two terminals that ask for one port at once share one listener, which ends with the last of them", async () => {
  const { device } = pair()
  const port = await free()
  const [one, two] = [new AbortController(), new AbortController()]
  const opened = await Promise.all([device.open({ sessionId: chat, port, owner: one.signal }), device.open({ sessionId: chat, port, owner: two.signal })])
  expect(opened[0].localPort).toBe(opened[1].localPort)
  expect(opened.map((item) => item.reused)).toEqual([false, true])
  expect(device.count()).toBe(1)
  one.abort()
  expect(device.count()).toBe(1)
  two.abort()
  expect(device.count()).toBe(0)
}, 20_000)

test("a terminal that leaves while its port opens leaves no listener behind, unless another one waits for it", async () => {
  const { device, control } = pair()
  const port = await free()
  let answer = () => {}
  control.gate = new Promise<void>((resolve) => { answer = resolve })
  const left = new AbortController()
  const alone = device.open({ sessionId: chat, port, owner: left.signal })
  while (!control.opens) await Bun.sleep(1)
  left.abort()
  answer()
  await expect(alone).rejects.toThrow("has disconnected")
  expect(device.count()).toBe(0)

  control.gate = new Promise<void>((resolve) => { answer = resolve })
  const [first, stays] = [new AbortController(), new AbortController()]
  const gone = device.open({ sessionId: chat, port, owner: first.signal })
  const kept = device.open({ sessionId: chat, port, owner: stays.signal })
  while (control.opens < 2) await Bun.sleep(1)
  first.abort()
  answer()
  await expect(gone).rejects.toThrow("has disconnected")
  expect(await get((await kept).localPort)).toBe("served")
}, 20_000)

test("a forward closed twice does not close the one opened again under its port", async () => {
  const { device } = pair()
  const port = await free()
  const owner = new AbortController()
  await device.open({ sessionId: chat, port, owner: owner.signal })
  expect(device.closeChat(chat)).toBe(1)
  const again = await device.open({ sessionId: chat, port })
  owner.abort()
  expect(device.count()).toBe(1)
  expect(await get(again.localPort)).toBe("served")
}, 20_000)
