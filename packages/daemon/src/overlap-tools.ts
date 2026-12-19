/**
 * What overlap notes (docs/overlap.md, repo-overlap.ts) track, kept apart from the tracker so the daemon can tell a tracked call
 * without loading it: a call of any other tool never evaluates repo-overlap.ts.
 */

/** Native and Claude Code tool names, and the shells and editors other engines report (repo-overlap.ts `kindOf`). */
export const OVERLAP_TOOLS = /^(shell|shell_session|bash|Bash|exec_command|command|edit|write|apply_patch|notebook_edit|Edit|Write|MultiEdit|NotebookEdit|multi_edit)$/

/** Codex's and pi's tool items that are not a command line or an edit: an MCP tool (`server.tool`), a search, a picture. */
const NOT_A_COMMAND = /^([\w-]+\.[\w-]+|image_generation|webSearch|web_search|todoList|read|grep|find|ls|glob|reasoning|plan|collabAgentToolCall)$/

/** A tool call an engine running its own tools reported (its item's title), as overlap notes know it; undefined for one that only reads. */
export function foreignCall(title: string): { tool: string; command?: string; files?: string[] } | undefined {
  const text = title.trim()
  if (!text || NOT_A_COMMAND.test(text)) return undefined
  // Codex names a file change by its files; pi names its tools.
  if (/^editar /.test(text)) return { tool: "edit", files: text.slice(7).split(", ").filter(Boolean) }
  if (text === "edit" || text === "write") return { tool: "edit", files: [] }
  if (text === "bash") return { tool: "shell", command: "bash" }
  return { tool: "shell", command: text }
}
