import { expect, test } from "bun:test"
import { DEFAULT_TUI_PROFILE, writeTuiProfile } from "../src/view/tui-profile"
import { appHarness, plain, scratch } from "./extensions-harness"

for (const footerIcons of ["none", "glyph"] as const) {
  test(`Codex footer waits for a receipt (${footerIcons})`, async () => {
    const layout = scratch()
    try {
      writeTuiProfile(layout.dataDir, { ...DEFAULT_TUI_PROFILE, sidebar: "hidden", footerPack: "off", footerIcons })
      const model = "codex:gpt-5"
      const h = await appHarness({ dataDir: layout.dataDir, width: 140, height: 30, mode: "balanced",
        reply: command => command.type === "models.list" ? { ok: true, result: { engine: "native", selectable: true, models: [{ id: model, name: "GPT-5", engine: "codex" }], defaults: { model }, roles: {}, effective: { model }, session: { fast: true } } } : undefined })
      await h.start({ onboarded: true, tier: "balanced", view: "balanced", reducedMotion: true })
      h.message("hello", "hi")
      h.app.render()
      expect(h.frames.at(-1)!.map(plain).join("\n")).toContain(footerIcons === "none" ? "fast?" : "⚡?")
    } finally { layout.cleanup() }
  })
}
