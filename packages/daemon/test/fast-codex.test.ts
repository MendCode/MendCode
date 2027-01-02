import { expect, test } from "bun:test"
import { fastFor } from "@mendcode/protocol/wire"
import { CODEX_MODEL } from "@mendcode/engine-codex"

test("standalone Codex launch uses the shared switch for the engine default", async () => {
  const source = await Bun.file(new URL("../src/main.ts", import.meta.url)).text()
  const launch = source.slice(source.indexOf(': engineName === "codex"\n      ?'), source.indexOf(': createFauxEngine!'))
  expect(launch).toContain('get fast() { return fastFor(store.settings.get(), { engine: "codex", id: codex!.CODEX_MODEL }) }')
  expect(fastFor({ fastGpt: true }, { engine: "codex", id: CODEX_MODEL })).toBe(true)
})
