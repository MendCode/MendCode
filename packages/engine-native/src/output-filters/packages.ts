import { FAILURE_LINE, type OutputFilter } from "./types"

const TOOL = /(?:^|[\s;&|(])(?:cargo\s+(?:build|check|run|install|fetch|update|clippy|add)|(?:npm|pnpm|yarn|bun)\s+(?:install|i|add|ci|update|upgrade|remove|rm)|pip3?\s+install|python3?\s+-m\s+pip\s+install|go\s+(?:build|get|mod\s+download))\b/
/** One line of a build or an install that only reports progress: a crate compiled, a package resolved, a wheel fetched, a bar drawn. */
const PROGRESS = /^\s*(?:(?:Compiling|Downloading|Downloaded|Checking|Fresh|Updating|Locking|Blocking|Unpacking|Resolving|Fetching|Collecting|Using cached|Obtaining|Preparing metadata|Building wheel|Installing build dependencies|Getting requirements)\b|Progress: resolved\b|Packages: [+-]|[+-]{8,}\s*$|npm (?:http|timing|verb|sill)\b|[━╸╺█▓░=]{8,})/

/** Package manager and build progress folds to a count; errors, warnings, summaries (`added 40 packages`, `Finished …`) and the last lines stay. */
export const packages: OutputFilter = {
  id: "packages",
  matches: ({ tool, command }) => (tool === "shell" || tool === "shell_output") && TOOL.test(command),
  apply(text) {
    const out: string[] = []
    let folded = 0
    const flush = () => {
      if (folded > 0) out.push(`· ${folded} progress line${folded === 1 ? "" : "s"} omitted`)
      folded = 0
    }
    for (const line of text.split("\n")) {
      if (PROGRESS.test(line) && !FAILURE_LINE.test(line)) { folded++; continue }
      flush()
      out.push(line)
    }
    flush()
    return out.join("\n")
  },
}
