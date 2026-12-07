import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { TOOL_DESIGN_NAME, TOOL_DESIGNS_DIR } from "@mendcode/protocol/wire"

/**
 * `mendcode tool-design scaffold <name>`: a complete tool design file in `<data dir>/tool-designs/<name>.json`, every field written
 * out with the value the default `rail` design has, so a change is one edit. Only the file system; no daemon. The terminal reads
 * the file when it starts or when the design is chosen (`/customize` > Tools > Tool design, or the `toolDesign` setting).
 */

export function toolDesignStarter(name: string): string {
  const design = {
    label: name,
    description: "Describe how your tool cards look",
    header: { mark: "kind", bullet: ["●", "*"], call: "spaced", label: true },
    rail: { kind: "line", glyph: ["│", "|"] },
    diff: { tint: "row", numbers: true, signs: true },
    output: { rows: 6 },
    glyphs: { read: ["▤", "r"], grep: ["⌕", "?"], shell: ["$", "$"] },
    colors: { label: "muted", target: "text", number: "muted", added: "success", removed: "error", addedBg: "diffAddedBg", removedBg: "diffRemovedBg", output: "muted" },
  }
  return `${JSON.stringify(design, null, 2)}\n`
}

export type ToolDesignScaffoldResult = { ok: true; file: string } | { ok: false; message: string }

/** Writes the starter; never replaces a file unless `force`. */
export function scaffoldToolDesign(options: { dataDir: string; name: string; force?: boolean }): ToolDesignScaffoldResult {
  if (!TOOL_DESIGN_NAME.test(options.name)) return { ok: false, message: `"${options.name}" is not a design name (letters, digits, . _ -, at most 40)` }
  const folder = path.join(options.dataDir, TOOL_DESIGNS_DIR)
  const file = path.join(folder, `${options.name}.json`)
  if (existsSync(file) && !options.force) return { ok: false, message: `${file} exists; edit it or pass --force` }
  mkdirSync(folder, { recursive: true })
  writeFileSync(file, toolDesignStarter(options.name))
  return { ok: true, file }
}
