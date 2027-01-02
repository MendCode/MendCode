import { expect, test } from "bun:test"
import { sidebarWindowStart, scrollSidebarWindow, type SidebarScroll } from "../src/view/sidebar-window"

test("opening a chat after wheeling down keeps its row and follows only past the edges", () => {
  const scroll: SidebarScroll = { anchor: "first", start: 0, max: 90 }
  const draw = (anchorIndex: number) => sidebarWindowStart({ total: 100, shownRoom: 10, overflow: true, anchorIndex, scroll })
  scrollSidebarWindow(scroll, 70)
  expect(draw(0)).toBe(70)
  scroll.top = undefined
  expect(draw(73)).toBe(70)
  expect(draw(-1)).toBe(70)
  expect(draw(80)).toBe(71)
  expect(draw(69)).toBe(69)
})
