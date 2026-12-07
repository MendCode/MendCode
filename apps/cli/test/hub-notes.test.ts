import { expect, test } from "bun:test"
import { hubNote } from "../src/view/hub-notes"

test("a command that still works on this machine's data says where it runs while a hub chat is open", () => {
  expect(hubNote("loops", "vps")).toBe("runs on vps: loops run on this machine; the loops of this chat on vps are not listed here")
  expect(hubNote("loop", "vps")).toBe(hubNote("loops", "vps"))
  expect(hubNote("stats", "vps")).toBe(hubNote("usage", "vps"))
})

test("no line without a hub chat, for a command that is not listed, or with a replaced table", () => {
  expect(hubNote("loops", undefined)).toBeUndefined()
  expect(hubNote("help", "vps")).toBeUndefined()
  expect(hubNote("fork", "vps", { fork: "mine on {hub}" })).toBe("runs on vps: mine on vps")
})
