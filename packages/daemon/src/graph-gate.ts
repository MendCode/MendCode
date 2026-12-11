import type { GraphIndexMode, IndexGate } from "@mendcode/codegraph"
import type { Settings } from "@mendcode/protocol"
import { canonicalDir } from "@mendcode/tools"
import type { CodegraphStatusHub } from "./codegraph-status"

/** The code graph's tools, as tool patterns: what a folder the graph does not index leaves out of the model's list. */
export const GRAPH_TOOL_PATTERNS = ["graph_*", "code_search"] as const

/**
 * The graph tools a session in `directory` does not get, for native sessions and every external harness alike. Only a folder the
 * gate skips (graph off, the home folder, no project, several repositories) hides them, and the footer is told why once. A large
 * repository and one still being indexed keep them listed: their answers say the graph is partial or still building.
 */
export function hiddenGraphTools({ gate, mode, status, directory }: { gate: IndexGate; mode: GraphIndexMode; status: Pick<CodegraphStatusHub, "get" | "publish">; directory: string }): readonly string[] {
  const verdict = gate.peek({ cwd: directory, mode })
  if (!verdict || verdict.index) return []
  const last = status.get(directory)
  if (last?.state !== "skipped" || last.reason !== verdict.reason) status.publish({ cwd: directory, state: "skipped", reason: verdict.reason })
  return GRAPH_TOOL_PATTERNS
}

/** Where the code graph indexes for `directory`: the project's own `/graph` choice, then the global `codegraph_index`, then `auto`. */
export function graphIndexMode(settings: Pick<Settings, "codegraph_index" | "projectConfig">, directory: string): GraphIndexMode {
  const projects = settings.projectConfig
  return projects?.[canonicalDir(directory)]?.codegraph_index ?? projects?.[directory]?.codegraph_index ?? settings.codegraph_index ?? "auto"
}

/** The folders `/graph scope` limits `directory`'s graph to; undefined: the whole folder. */
export function graphScope(settings: Pick<Settings, "projectConfig">, directory: string): readonly string[] | undefined {
  const projects = settings.projectConfig
  return projects?.[canonicalDir(directory)]?.codegraph_scope ?? projects?.[directory]?.codegraph_scope
}
