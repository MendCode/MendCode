import { existsSync, readFileSync } from "node:fs"
import type { HelpTable } from "./fast-help"

/** The table as gzip in base64: the help pages repeat each other, so the binary carries well under half their size. */
export const packHelpTable = (table: HelpTable) => Buffer.from(Bun.gzipSync(JSON.stringify(table), { level: 9 })).toString("base64")

/**
 * Bundle-time macro (fast-help.ts imports it `with { type: "macro" }`): inlines the help table scripts/build.ts captured and named in
 * MENDCODE_HELP_TABLE. Any other bundle or a run from source gets no table, so every argument runs the full program.
 */
export function packedHelpTable(): string {
  const file = process.env.MENDCODE_HELP_TABLE
  return file && existsSync(file) ? packHelpTable(JSON.parse(readFileSync(file, "utf8")) as HelpTable) : ""
}
