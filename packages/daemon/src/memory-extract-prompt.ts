import { readFileSync } from "node:fs"
import instructions from "../prompts/memory-extract.md" with { type: "file" }
import full from "../prompts/memory-extract-full.md" with { type: "file" }

/**
 * The after-turn extractor's request: the packaged criteria (prompts/memory-extract.md; the full tier's
 * prompts/memory-extract-full.md also keeps decisions and rules shown by the user's reactions, never the state of the work, with scores), then, when there are any, the closest
 * rules already saved (the caller bounds them) so it does not say them again, then the redacted digest of the turn.
 */
export function memoryExtractionPrompt(digest: string, fullTier = false, saved: readonly string[] = []) {
  const known = saved.length ? `\n\nContext only, not evidence. A changed rule is not a repetition.\nAlready saved, do not repeat these or reword them:\n${saved.map((line) => `- ${line}`).join("\n")}` : ""
  return `${readFileSync(fullTier ? full : instructions, "utf8").trim()}${known}\n\n${digest}`
}
