import { expect, test } from "bun:test"
import { sidebarTabs } from "../src/view/sidebar-tabs"
import { SIDEBAR_TAB_STYLES } from "../src/view/tui-profile"
import { lineWidth } from "../src/view/wrap"

test("tab labels, keyboard selection and hit ranges share the same columns", () => {
  for (const style of SIDEBAR_TAB_STYLES) for (const width of [9, 24, 33, 34, 35]) {
    const { line, rule, spans } = sidebarTabs(width, style, true, "button:sidebar.search", true)
    expect(lineWidth(line)).toBe(width)
    expect(lineWidth(rule)).toBe(width)
    const text = line.map(s => s.text).join("")
    expect(line.find(s => s.underline)?.text).toContain("S")
    expect(rule[1]?.fg).toBe("primary")
    for (const [i, { from, to }] of spans.entries()) {
      expect(from).toBe(spans[i - 1]?.to ?? 0)
      if (width >= 24) expect(text.slice(from, to)).toContain(["All", "Recent", "Search"][i]!)
    }
    expect(spans.at(-1)?.to).toBe(width)
  }
})
