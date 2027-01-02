import { describe, expect, test } from "bun:test"
import { looksLikePath } from "../src/view/folder-browse"
import { folderChoices } from "../src/view/folder-choices"
import { CLICK_GUARD_MS, noteSidebarFrame, sidebarClickAllowed } from "../src/view/sidebar-window"

const HOME = "/Users/me"
const FOLDERS = ["/work/app", `${HOME}/code/api`, "/other/api", "/work/site"]

describe("the folders a new chat can start in", () => {
  test("the open folder first, then the known ones in the order given; folders that share a name are told apart by their parent", () => {
    const choices = folderChoices({ folders: FOLDERS, opened: "/work/app", query: "", home: HOME })
    expect(choices.map((choice) => [choice.label, choice.kind])).toEqual([["app", "open"], ["code/api", "known"], ["other/api", "known"], ["site", "known"]])
    expect(choices[1]!.detail).toBe("~/code/api")
  })

  test("typing filters by every word, anywhere in the path, whatever the case or the accents", () => {
    expect(folderChoices({ folders: ["/work/Café", "/work/tea"], opened: "/work/tea", query: "cafe", home: HOME }).map((choice) => choice.directory)).toEqual(["/work/Café"])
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
