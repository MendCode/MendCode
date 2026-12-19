import { afterEach, describe, expect, test } from "bun:test"
import { DEFAULT_TUI_PROFILE, writeTuiProfile, type TuiProfile } from "../src/view/tui-profile"
import { appHarness, extension, plain, scratch } from "./extensions-harness"
import { FIVE_ROWS, quotaScene } from "./footer-rows-fixture"

const open: Array<() => void> = []
afterEach(() => { for (const cleanup of open.splice(0)) cleanup() })

/** The pages that open from a slash command with no daemon data of their own. */
const PAGES = ["/sessions", "/workflows", "/loops", "/settings", "/help", "/usage", "/memory", "/skills", "/tools"]
const FOOTER = ["EXTFOOT", "CODEX 7d", "CLAUDE 7d", "graph on"]

async function session({ profile = {}, mode = "full", extFooter = false }: { profile?: Partial<TuiProfile>; mode?: "balanced" | "full"; extFooter?: boolean }) {
  const layout = scratch()
  open.push(layout.cleanup)
  if (extFooter) layout.write("data/extensions/f.ts", extension("f", `api.slot("footer.replace", () => [[{ text: "EXTFOOT1" }], [{ text: "EXTFOOT2" }], [{ text: "EXTFOOT3" }]])`))
  writeTuiProfile(layout.dataDir, { ...DEFAULT_TUI_PROFILE, ...profile })
  const h = await appHarness({ dataDir: layout.dataDir, directory: layout.project, width: 160, height: 40, mode })
  await h.start({ onboarded: true, tier: mode, reducedMotion: true })
  for (const event of quotaScene("fresh")) h.app.onGlobal(event as never)
  h.message("hello", "hi")
  h.app.render()
  const text = () => h.frames.at(-1)!.map(plain)
  // The footer sits at the bottom of the screen (the sidebar header also names the folder, so only the last rows count).
  const footerRows = () => text().slice(-6).filter((row) => [...FOOTER, layout.project].some((mark) => row.includes(mark)))
  const goto = async (command: string) => {
    await h.type(command)
    await h.key("\r")
    await Bun.sleep(30)
    h.app.render()
  }
  return { h, text, footerRows, goto }
}

describe("a full page does not draw the chat footer", () => {
  const scenes: Array<[string, Parameters<typeof session>[0]]> = [
    ["full view, the default footer rows", {}],
    ["balanced view with an extension that replaces the footer", { mode: "balanced", extFooter: true }],
    ["full view with five footer rows", { profile: FIVE_ROWS }],
  ]
  for (const [name, options] of scenes) test(name, async () => {
    const chat = await session(options)
    expect(chat.footerRows().length).toBeGreaterThan(0)
    for (const page of PAGES) {
      const s = await session(options)
      await s.goto(page)
      expect({ page, footer: s.footerRows() }).toEqual({ page, footer: [] })
    }
  })

  test("pageFooter also brings back a footer made of footerRows and the full view's default rows", async () => {
    for (const profile of [{ ...FIVE_ROWS, pageFooter: true }, { pageFooter: true }]) {
      const s = await session({ profile })
      await s.goto("/sessions")
      expect(s.footerRows().length).toBeGreaterThan(0)
    }
  })

  test("pageFooter brings the footer back under a page", async () => {
    const s = await session({ mode: "balanced", extFooter: true, profile: { pageFooter: true } })
    await s.goto("/sessions")
    expect(s.footerRows().length).toBeGreaterThan(0)
  })
})
