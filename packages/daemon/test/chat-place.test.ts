import { describe, expect, test } from "bun:test"
import { createIdFactory } from "@mendcode/protocol"
import { forgetDeviceChat, markDeviceChat, placeLine } from "../src/chat-place"
import { createMemoryAppender } from "../src/run-limits"

const ids = createIdFactory()

describe("where a chat runs", () => {
  test("a chat nobody prompted from a device gets no line, so its prompt does not grow", () => {
    expect(placeLine(ids("session"), "vps")).toBe("")
    expect(placeLine(undefined, "vps")).toBe("")
  })

  test("a chat a device prompted names this machine in one short line", () => {
    const session = ids("session")
    markDeviceChat(session)
    const line = placeLine(session, "vps-1")
    expect(line).toContain("vps-1")
    expect(line).toContain("localhost")
    expect(line).toContain("/ports")
    expect(line.includes("\n")).toBe(false)
    expect(line.length).toBeLessThan(260)
    forgetDeviceChat(session)
    expect(placeLine(session, "vps-1")).toBe("")
  })

  test("an engine with a process of its own gets the line after its base text and before the memory", () => {
    const session = ids("session")
    const appender = createMemoryAppender({ block: () => "MEMORY", noMemory: () => false, place: (id) => placeLine(id, "vps") })
    expect(appender.forSession(() => "BASE", session)("/p")).toBe("BASE\n\nMEMORY")
    markDeviceChat(session)
    const text = appender.forSession(() => "BASE", session)("/p")!
    expect(text.startsWith("BASE\n\nThis chat runs on vps")).toBe(true)
    expect(text.endsWith("\n\nMEMORY")).toBe(true)
    forgetDeviceChat(session)
  })
})
