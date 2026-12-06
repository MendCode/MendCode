import { describe, expect, test } from "bun:test"
import { MAX_FRAME_BYTES } from "@mendcode/protocol"
import { createRecentReplies, RECENT_LARGE_BUDGET_BYTES, RECENT_LARGE_REPLY_BYTES } from "../src/daemon"

const CHUNK_REPLY = 131_200 // a 96 KB attachment chunk as base64 in its frame

describe("replies kept for retried commands", () => {
  test("a retried small reply is answered from the cache, and the oldest leaves past the count", () => {
    const recent = createRecentReplies<string>({ count: 3 })
    for (const id of ["a", "b", "c", "d"]) recent.set(id, `ack ${id}`, 120)
    expect(recent.get("a")).toBeUndefined()
    expect(recent.get("d")).toBe("ack d")
    expect(recent.size).toBe(3)
  })

  test("a long session of picture chunks and history pages holds at most the byte budget of them", () => {
    const recent = createRecentReplies<string>()
    for (let i = 0; i < 1_000; i++) recent.set(`read ${i}`, `chunk ${i}`, CHUNK_REPLY)
    expect(recent.largeBytes).toBeLessThanOrEqual(RECENT_LARGE_BUDGET_BYTES)
    expect(recent.get("read 999")).toBe("chunk 999")
    expect(recent.get("read 0")).toBeUndefined()
    expect(recent.size).toBeLessThanOrEqual(Math.ceil(RECENT_LARGE_BUDGET_BYTES / CHUNK_REPLY))
  })

  test("large reads never push out the answer of a command that changed something", () => {
    const recent = createRecentReplies<string>()
    recent.set("submit", "queued", 200)
    for (let i = 0; i < 5_000; i++) recent.set(`read ${i}`, `chunk ${i}`, CHUNK_REPLY)
    expect(recent.get("submit")).toBe("queued")
  })

  test("a large answer let go still marks its command as run, so a retried change is not run again", () => {
    const recent = createRecentReplies<string>()
    recent.set("settings.set", "whole settings", CHUNK_REPLY)
    for (let i = 0; i < 20; i++) recent.set(`read ${i}`, `chunk ${i}`, CHUNK_REPLY)
    expect(recent.get("settings.set")).toBeUndefined()
    expect(recent.dropped("settings.set")).toBe(true)
    expect(recent.dropped("never sent")).toBe(false)
    recent.set("settings.set", "answered again", 64)
    expect(recent.dropped("settings.set")).toBe(false)
  })

  test("the newest large reply is kept even when it alone is over the budget", () => {
    const recent = createRecentReplies<string>({ budget: 1_000 })
    recent.set("old", "old page", RECENT_LARGE_REPLY_BYTES + 1)
    recent.set("page", "newest page", MAX_FRAME_BYTES)
    expect(recent.get("page")).toBe("newest page")
    expect(recent.get("old")).toBeUndefined()
    expect(recent.largeBytes).toBe(MAX_FRAME_BYTES)
  })

  test("an answer stored again under the same command replaces the first, counted once", () => {
    const recent = createRecentReplies<string>()
    recent.set("x", "first", CHUNK_REPLY)
    recent.set("x", "second", 64)
    expect(recent.get("x")).toBe("second")
    expect(recent.largeBytes).toBe(0)
    expect(recent.size).toBe(1)
  })
})
