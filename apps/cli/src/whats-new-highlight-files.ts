import fs from "node:fs"
import type { Highlight } from "./whats-new-highlights/types"

/** Evaluated by Bun at bundle time, or on demand in source-mode tests. */
export function packedHighlights(): Highlight[] {
  const directory = new URL("./whats-new-highlights/", import.meta.url)
  return fs.readdirSync(directory).filter((name) => name.endsWith(".json")).sort().map((name) => JSON.parse(fs.readFileSync(new URL(name, directory), "utf8")))
}
