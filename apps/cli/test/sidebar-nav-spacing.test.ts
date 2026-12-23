import { expect, test } from "bun:test"
import type { BotListReport } from "@mendcode/protocol"
import { glyphSet } from "../src/ui/theme"
import { renderMultiSidebar, type MultiInput } from "../src/view/sidebar-multi"
import { plain } from "./session-ui-harness"

test("sections have a blank line before the next heading and icons only in Nerd mode", () => {
  const bots = { bots: [{ name: "helper", identity: { shape: "circle", color: "success" }, state: "idle", projects: [] }], external: [], problems: [] } as unknown as BotListReport
  const input: MultiInput = { sessions: [], current: "open", directory: "/work", focused: false, height: 30, now: 1000, sections: ["bots", "projects"], bots, icons: false, open: new Map(), tabStyle: "lines", places: { tucked: { count: 1, rows: [] } } }
  const lines = renderMultiSidebar({ ...input, glyphs: glyphSet("nerd") }).rows.map(plain)
  expect(lines.join("\n")).toContain("\u{f06a9} Bots")
  for (const label of ["\uf07b Projects", "\uf187 Tucked away"]) {
    const i = lines.findIndex(row => row.includes(label))
    expect(i).toBeGreaterThan(1)
    expect(lines[i - 1]!.trim()).toBe("│")
    expect(lines[i - 2]!.trim()).not.toBe("│")
  }
  const ascii = renderMultiSidebar({ ...input, ascii: true }).rows.map(plain).join("\n")
  expect(ascii).toContain("Tucked away")
  expect(ascii).not.toMatch(/[\uf07b\uf187\u{f06a9}]/u)
})
