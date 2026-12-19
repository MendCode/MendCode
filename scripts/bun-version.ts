import { readFileSync } from "node:fs"
import path from "node:path"

/**
 * The Bun every release is built and tested with (`.bun-version`, the same number as the workflows). Parsers, sockets and memory differ
 * between Bun versions, so a suite that passes, or a binary built, on another one says little about what ships.
 */
export const pinnedBun = () => readFileSync(path.join(import.meta.dir, "..", ".bun-version"), "utf8").trim()

/** What to print when `running` is not the pinned Bun; undefined when it is. */
export function bunMismatch({ running = Bun.version, pinned = pinnedBun(), doing }: { running?: string; pinned?: string; doing: string }): string | undefined {
  if (running === pinned) return undefined
  return `WARNING: ${doing} with Bun ${running}, but releases and CI use Bun ${pinned} (.bun-version). Results can differ. Get it with: bun upgrade, or https://github.com/oven-sh/bun/releases/tag/bun-v${pinned}`
}

/** Prints the mismatch on stderr; with `MENDCODE_REQUIRE_BUN=1` it ends the process instead of only warning. */
export function checkBun(doing: string) {
  const message = bunMismatch({ doing })
  if (!message) return
  console.error(message)
  if (process.env.MENDCODE_REQUIRE_BUN === "1") process.exit(1)
}
