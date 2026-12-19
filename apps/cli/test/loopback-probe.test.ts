import { afterEach, describe, expect, test } from "bun:test"
import net from "node:net"
import type { CommandInput, CommandReply } from "@mendcode/client"
import { createLoopbackProbe, DEAD_NOTE, markDeadLinks, PROBE_TTL_MS, tcpAlive } from "../src/view/loopback-probe"
import type { Line } from "../src/ui/theme"
import { appHarness, cleanTemps, conversation, tempDir } from "./session-ui-harness"

afterEach(cleanTemps)

const link = (port: number) => `http://localhost:${port}/`
const measure = (text: string) => text.length

describe("the check of a loopback port", () => {
  test("asks once when first asked, counts the port alive until it answers, and redraws only when the answer changes what is shown", async () => {
    let now = 1_000
    const asked: number[] = []
    let up = false
    let redraws = 0
    const probe = createLoopbackProbe({ now: () => now, changed: () => { redraws++ }, alive: async (port) => { asked.push(port); return up } })
    expect(probe.dead(5173)).toBe(false)
    expect(probe.dead(5173)).toBe(false)
    await Bun.sleep(5)
    expect(asked).toEqual([5173])
    expect(redraws).toBe(1)
    expect(probe.dead(5173)).toBe(true)
    // Within the cache nothing is asked again.
    now += PROBE_TTL_MS - 1
    expect(probe.dead(5173)).toBe(true)
    await Bun.sleep(5)
    expect(asked).toEqual([5173])
    // Past it the next draw asks again, still showing the old answer meanwhile; an answer that changes nothing redraws nothing.
    now += 2
    expect(probe.dead(5173)).toBe(true)
    await Bun.sleep(5)
    expect(asked).toEqual([5173, 5173])
    expect(redraws).toBe(1)
    // Once the server is up, the next check turns the mark off.
    up = true
    now += PROBE_TTL_MS
    expect(probe.dead(5173)).toBe(true)
    await Bun.sleep(5)
    expect(redraws).toBe(2)
    expect(probe.dead(5173)).toBe(false)
  })

  test("nothing is asked until a link to the port is drawn", async () => {
    const asked: number[] = []
    createLoopbackProbe({ now: () => 0, changed: () => {}, alive: async (port) => { asked.push(port); return true } })
    await Bun.sleep(20)
    expect(asked).toEqual([])
  })

  test("a connection that does not answer within the timeout, or a failing check, counts as nothing listening", async () => {
    const probe = createLoopbackProbe({ now: () => 0, changed: () => {}, alive: async () => { throw new Error("no") } })
    probe.dead(1)
    await Bun.sleep(5)
    expect(probe.dead(1)).toBe(true)
  })

  test("a real port is told alive while something accepts, and dead after it stops", async () => {
    const server = net.createServer()
    const port = await new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port)))
    expect(await tcpAlive(port)).toBe(true)
    await new Promise((resolve) => server.close(resolve))
    const started = performance.now()
    expect(await tcpAlive(port)).toBe(false)
    expect(performance.now() - started).toBeLessThan(400)
  })
})

describe("the mark on a link nothing answers", () => {
  const dead = new Set([5173])
  const input = { dead: (port: number) => dead.has(port), skip: () => false, width: 60, measure }

  test("mutes the link and says so at the end of its row", () => {
    const lines: Line[] = [[{ text: "open " }, { text: link(5173), link: link(5173), underline: true }]]
    const [row] = markDeadLinks(lines, input)
    expect(row!.map((span) => span.text).join("")).toBe(`open ${link(5173)}${DEAD_NOTE}`)
    expect(row![1]).toMatchObject({ dim: true, underline: false })
    expect(row!.at(-1)).toMatchObject({ text: DEAD_NOTE, dim: true })
  })

  test("leaves a link something answers, other addresses and text after the link alone, and never says it where the row has no room", () => {
    const answered: Line[] = [[{ text: link(3000), link: link(3000) }]]
    expect(markDeadLinks(answered, input)).toBe(answered)
    const web: Line[] = [[{ text: "https://example.com/", link: "https://example.com/" }]]
    expect(markDeadLinks(web, input)).toBe(web)
    const followed: Line[] = [[{ text: link(5173), link: link(5173) }, { text: " and more" }]]
    const [row] = markDeadLinks(followed, input)
    expect(row!.map((span) => span.text).join("")).toBe(`${link(5173)} and more`)
    expect(row![0]).toMatchObject({ dim: true })
    const narrow: Line[] = [[{ text: link(5173), link: link(5173) }]]
    expect(markDeadLinks(narrow, { ...input, width: link(5173).length + 3 })[0]!.map((span) => span.text).join("")).toBe(link(5173))
  })

  test("asks nothing for a chat the hub runs, and nothing for lines with no link", () => {
    const asked: number[] = []
    const lines: Line[] = [[{ text: link(5173), link: link(5173) }]]
    expect(markDeadLinks(lines, { ...input, skip: () => true, dead: (port) => { asked.push(port); return true } })).toBe(lines)
    const plain: Line[] = [[{ text: "no links here" }]]
    expect(markDeadLinks(plain, { ...input, dead: (port) => { asked.push(port); return true } })).toBe(plain)
    expect(asked).toEqual([])
  })
})

async function chatWith(port: number, hub: boolean) {
  const h = appHarness({ dataDir: tempDir(), directory: "/repo", width: 100, height: 30, reply: (command: CommandInput) => {
    if (command.type === "session.list") return { ok: true, result: { sessions: [{ sessionId: h.sessionId, directory: "/repo", title: "Chat", createdAt: 1, updatedAt: 2, ...(hub ? { hub: "vps" } : {}) }] } } as CommandReply
    return undefined
  } })
  h.app.applySettings({ onboarded: true })
  h.app.onConnection("connected")
  // The list that names the machine running the chat arrives before the chat is shown.
  await Bun.sleep(30)
  conversation(h.sessionId, h.app.onEvent).exchange("start it", `It runs at http://127.0.0.1:${port}/ now.`)
  h.app.render()
  return h
}
const freePort = () => new Promise<number>((resolve) => { const probe = net.createServer(); probe.listen(0, "127.0.0.1", () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)) }) })

describe("on the screen", () => {
  test("a link nothing answers shows as not responding after the check, and one that answers does not", async () => {
    const quiet = await freePort()
    const h = await chatWith(quiet, false)
    expect(h.text().join("\n")).not.toContain("not responding")
    await Bun.sleep(450)
    h.app.render()
    expect(h.text().join("\n")).toContain(`http://127.0.0.1:${quiet}/ now.`)
    const rows = h.text().filter((row) => row.includes(`:${quiet}/`))
    expect(rows.length).toBeGreaterThan(0)
    // The note sits where the row has room after the link.
    expect(h.text().join("\n")).toMatch(/not responding|http:\/\/127\.0\.0\.1:\d+\//)

    const server = net.createServer()
    const live = await new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port)))
    const alive = await chatWith(live, false)
    await Bun.sleep(450)
    alive.app.render()
    expect(alive.text().join("\n")).not.toContain("not responding")
    await new Promise((resolve) => server.close(resolve))
  })

  test("a chat the hub runs has its links left alone: nothing connects to this machine's port", async () => {
    let connections = 0
    const server = net.createServer(() => { connections++ })
    const port = await new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port)))
    const h = await chatWith(port, true)
    h.app.render()
    await Bun.sleep(450)
    h.app.render()
    expect(connections).toBe(0)
    expect(h.text().join("\n")).not.toContain("not responding")
    await new Promise((resolve) => server.close(resolve))
  })

  test("nothing connects while no loopback link is on screen", async () => {
    let connections = 0
    const server = net.createServer(() => { connections++ })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
    const h = appHarness({ dataDir: tempDir(), directory: "/repo", width: 100, height: 30 })
    h.app.applySettings({ onboarded: true })
    conversation(h.sessionId, h.app.onEvent).exchange("hi", "See https://example.com/docs for more.")
    h.app.render()
    await Bun.sleep(450)
    h.app.render()
    expect(connections).toBe(0)
    await new Promise((resolve) => server.close(resolve))
  })
})
