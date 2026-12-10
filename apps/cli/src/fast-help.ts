import { writeSync } from "node:fs"
import { packedHelpTable } from "./fast-help-table" with { type: "macro" }

/** Every help and version answer, captured from the full program when the binary was built (scripts/help-table.ts); empty from source. */
export type HelpTable = { texts: string[]; answers: Record<string, number> }

// Named once only: the minifier copies a constant into every place that names it.
const PACKED = packedHelpTable()

/** The table packedHelpTable inlined (gzip, base64); no table when the bundle was not made by scripts/build.ts. */
export const unpackHelpTable = (packed: string): HelpTable => packed ? JSON.parse(new TextDecoder().decode(Bun.gunzipSync(Uint8Array.fromBase64(packed)))) as HelpTable : { texts: [], answers: {} }

/** The answer the full program gives for exactly these arguments, when the build captured one. */
export function helpAnswer(words: readonly string[], table: HelpTable = unpackHelpTable(PACKED)): string | undefined {
  const index = table.answers[words.join(" ")]
  return index === undefined ? undefined : table.texts[index]
}

/**
 * Prints the captured answer straight to the stdout descriptor: `process.stdout` would build a stream first, which costs more than
 * the rest of this start. Returns false when the arguments need the full program.
 */
export function printHelp(words: readonly string[], { table, write = (bytes) => writeSync(1, bytes) }: { table?: HelpTable; write?: (bytes: Uint8Array) => number } = {}): boolean {
  const text = helpAnswer(words, table)
  if (text === undefined) return false
  let bytes = new TextEncoder().encode(text)
  try {
    while (bytes.length) bytes = bytes.subarray(write(bytes))
  } catch (error) {
    // A reader that closed early (`| head`) gets what it read; a descriptor that cannot take it now gets the rest through the stream.
    if ((error as NodeJS.ErrnoException).code !== "EPIPE") process.stdout.write(bytes)
  }
  return true
}
