import { describe, expect, test } from "bun:test"
import type { Line } from "../src/ui/theme"
import { folderChoices, looksLikePath, renderNewChatBody } from "../src/view/new-chat-picker"
import { CLICK_GUARD_MS, noteSidebarFrame, sidebarClickAllowed } from "../src/view/sidebar-window"

const plain = (row: Line) => row.map((span) => span.text).join("")
const HOME = "/Users/me"
const FOLDERS = ["/work/app", `${HOME}/code/api`, "/other/api", "/work/site"]

describe("the folders a new chat can start in", () => {
  test("the open folder first, then the known ones in the order given; folders that share a name are told apart by their parent", () => {
    const choices = folderChoices({ folders: FOLDERS, opened: "/work/app", query: "", home: HOME })
    expect(choices.map((choice) => [choice.label, choice.kind])).toEqual([["app", "open"], ["code/api", "known"], ["other/api", "known"], ["site", "known"]])
    expect(choices[1]!.detail).toBe("~/code/api")
  })

  test("typing filters by every word, anywhere in the path, whatever the case", () => {
    expect(folderChoices({ folders: FOLDERS, opened: "/work/app", query: "API code", home: HOME }).map((choice) => choice.directory)).toEqual([`${HOME}/code/api`])
    expect(folderChoices({ folders: FOLDERS, opened: "/work/app", query: "work", home: HOME }).map((choice) => choice.label)).toEqual(["app", "site"])
    expect(folderChoices({ folders: FOLDERS, opened: "/work/app", query: "nothing", home: HOME })).toEqual([])
  })

  test("text that starts like a path leaves the known folders: the typed directory itself, then the ones that continue it, once each", () => {
    for (const query of ["/", "~", "~/co", "./x", "..", "../y", "a/b"]) expect(looksLikePath(query), query).toBe(true)
    for (const query of ["", "api", ".hidden"]) expect(looksLikePath(query), query).toBe(false)
    const choices = folderChoices({ folders: FOLDERS, opened: "/work/app", query: "~/code/", home: HOME, typedDirectory: `${HOME}/code`, completions: [{ directory: `${HOME}/code/api`, typed: "~/code/api/" }, { directory: `${HOME}/code/new`, typed: "~/code/new/" }, { directory: `${HOME}/code`, typed: "~/code/" }] })
    expect(choices.map((choice) => [choice.label, choice.kind, choice.typed])).toEqual([["~/code", "path", undefined], ["api/", "path", "~/code/api/"], ["new/", "path", "~/code/new/"]])
    expect(folderChoices({ folders: FOLDERS, query: "/no/such", home: HOME })).toEqual([])
  })
})

describe("the picker's card body", () => {
  const choices = folderChoices({ folders: FOLDERS, opened: "/work/app", query: "", home: HOME, browseRoot: "~/" })
  const body = (over: Partial<Parameters<typeof renderNewChatBody>[0]> = {}) => renderNewChatBody({ devices: ["This computer"], device: 0, query: "", choices, selected: 0, inner: 60, room: 20, ...over })

  test("the devices, the field with the count, the recent label, the folders with their parent, the picked path and the keys", () => {
    const text = body().map((row) => plain(row).trimEnd())
    expect(text[0]).toContain("This computer")
    expect(text[1]).toMatch(/^> .* 5$/)
    expect(text[2]).toBe("RECENT")
    expect(text.find((row) => row.includes("app"))).toMatch(/^› app +\/work\/ +open$/)
    expect(text.find((row) => row.includes("code/api"))).toMatch(/^ {2}code\/api +~\/code\/$/)
    expect(text.join("\n")).toContain("Browse folders…")
    expect(text.at(-1)).toContain("↵ start")
    expect(text.at(-1)).not.toContain("tab device")
    expect(text.at(-2)).toBe("/work/app")
  })

  test("a second device is a second tab with the key that moves between them", () => {
    const text = body({ devices: ["This computer", "my-hub"], device: 1 }).map((row) => plain(row).trimEnd())
    expect(text[0]).toMatch(/This computer\s+my-hub\s+tab device$/)
    expect(text.at(-1)).toContain("tab device")
    const filled = body({ devices: ["This computer", "my-hub"], device: 1 })[0]!.find((span) => span.text.includes("my-hub"))
    expect(filled?.bg).toBe("element")
  })

  test("the list keeps a fixed height and the picked row stays in view in a list taller than the room", () => {
    const many = Array.from({ length: 40 }, (_, n) => `/repos/r${String(n).padStart(2, "0")}`)
    const tall = renderNewChatBody({ devices: ["This computer"], device: 0, query: "", choices: folderChoices({ folders: many, query: "", home: HOME }), selected: 35, inner: 50, room: 14 })
    expect(tall.length).toBeLessThanOrEqual(14)
    expect(tall.map(plain).some((row) => /^› r35/.test(row))).toBe(true)
    expect(tall.map(plain).some((row) => /^ {2}r00/.test(row))).toBe(false)
    expect(body({ choices: choices.slice(0, 1) }).length).toBe(body().length)
  })

  test("nothing to offer says what to do; a path says there is no such directory; ASCII draws no other glyph", () => {
    expect(body({ choices: [], query: "zzz" }).map(plain).join("\n")).toContain("No folder matches · type a path")
    expect(body({ choices: [], query: "/zzz" }).map(plain).join("\n")).toContain("No such directory")
    expect(body({ choices: [] }).map(plain).join("\n")).toContain("No recent folder")
    for (const row of body({ ascii: true, choices: [choices[0]!, choices[2]!] }).map(plain)) expect(row).toMatch(/^[\x20-\x7e]*$/)
  })
})

describe("the click guard", () => {
  const hits = (ids: string[]) => ids.map((sessionId, index) => ({ row: index + 2, sessionId }))

  test("a click on a line whose row just changed is dropped; a line that kept its row takes it, and so does the changed one a moment later", () => {
    let guard = noteSidebarFrame(undefined, hits(["a", "b", "c"]), 1000, false)
    guard = noteSidebarFrame(guard, hits(["a", "x", "b", "c"]), 2000, false)
    expect(sidebarClickAllowed(guard, 2, 2010)).toBe(true)
    expect(sidebarClickAllowed(guard, 3, 2010)).toBe(false)
    expect(sidebarClickAllowed(guard, 5, 2010)).toBe(false)
    // Frames in between do not forget the change, and do not renew it either.
    guard = noteSidebarFrame(guard, hits(["a", "x", "b", "c"]), 2100, false)
    expect(sidebarClickAllowed(guard, 3, 2100)).toBe(false)
    expect(sidebarClickAllowed(guard, 3, 2000 + CLICK_GUARD_MS)).toBe(true)
    guard = noteSidebarFrame(guard, hits(["a", "x", "b", "c"]), 2000 + CLICK_GUARD_MS, false)
    expect(sidebarClickAllowed(guard, 3, 2000 + CLICK_GUARD_MS)).toBe(true)
  })

  test("a line that went blank is guarded too", () => {
    let guard = noteSidebarFrame(undefined, hits(["a", "b", "c"]), 1000, false)
    guard = noteSidebarFrame(guard, hits(["a", "b"]), 2000, false)
    expect(sidebarClickAllowed(guard, 4, 2001)).toBe(false)
  })

  test("a change the user made guards nothing, and neither does a list that fills from empty", () => {
    let guard = noteSidebarFrame(undefined, hits(["a", "b"]), 1000, false)
    guard = noteSidebarFrame(guard, hits(["b", "a"]), 2000, true)
    expect(sidebarClickAllowed(guard, 2, 2001)).toBe(true)
    guard = noteSidebarFrame(noteSidebarFrame(undefined, [], 1000, false), hits(["a", "b"]), 2000, false)
    expect(sidebarClickAllowed(guard, 2, 2001)).toBe(true)
    expect(sidebarClickAllowed(undefined, 2, 0)).toBe(true)
  })
})
