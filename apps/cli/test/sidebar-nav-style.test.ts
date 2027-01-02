import { expect, test } from "bun:test"
import { tuiProblems } from "@mendcode/protocol/wire"
import { DEFAULT_TUI_PROFILE, normalizeTuiProfile, readTuiProfile, SIDEBAR_TAB_STYLES, writeTuiProfile } from "../src/view/tui-profile"
import { scratch } from "./extensions-harness"

test("sidebar tabs default safely and all six choices survive save and reload", () => {
  const tmp = scratch()
  try {
    expect(DEFAULT_TUI_PROFILE.sidebarTabStyle).toBe("lines")
    expect(normalizeTuiProfile({ sidebarTabStyle: "dots" }).sidebarTabStyle).toBe("lines")
    expect(SIDEBAR_TAB_STYLES).toHaveLength(6)
    for (const sidebarTabStyle of SIDEBAR_TAB_STYLES) {
      expect(tuiProblems({ sidebarTabStyle })).toEqual([])
      writeTuiProfile(tmp.dataDir, { ...DEFAULT_TUI_PROFILE, sidebarTabStyle })
      expect(readTuiProfile(tmp.dataDir).sidebarTabStyle).toBe(sidebarTabStyle)
    }
  } finally { tmp.cleanup() }
})
