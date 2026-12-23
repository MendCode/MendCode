import { z } from "zod"
import { MAX_RESULTS } from "./types"

const callDepth = z.union([z.number().int().min(1).max(20), z.literal("all")]).optional()

/** Tool discovery needs these schemas, not a scanner or an indexer. Shared with the implementations. */
export const graphToolDefinitions = {
  find: {
    name: "graph_find",
    description: "Find a function, class or type by name, with file:line. TS/JS/Python/Go/Rust/Swift.",
    permission: "read",
    concurrent: true,
    args: z.object({
      query: z.string().trim().min(1),
      kind: z.string().optional(),
      path: z.string().optional(),
      limit: z.number().int().min(1).max(MAX_RESULTS).optional(),
      source: z.boolean().optional().describe("Show code"),
    }),
  },
  callers: {
    name: "graph_callers",
    description: "Who calls a symbol (in) or what it calls (out), across files.",
    permission: "read",
    concurrent: true,
    args: z.object({
      symbol: z.string().trim().min(1).describe("name, Class.method or path#name"),
      direction: z.enum(["in", "out"]).default("in"),
      depth: callDepth,
      path: z.string().optional(),
    }),
  },
  fileApi: {
    name: "graph_file_api",
    description: "One file's symbols with line spans and imports; cheaper than reading a large file.",
    permission: "read",
    concurrent: true,
    args: z.object({ path: z.string().min(1) }),
  },
  map: {
    name: "graph_map",
    description: "Project directories, languages and most-called symbols.",
    permission: "read",
    concurrent: true,
    args: z.object({
      path: z.string().optional().describe("Only under this directory"),
      depth: z.number().int().min(1).max(3).optional().describe("Directory levels to group by (default 2)"),
    }),
  },
  search: {
    name: "code_search",
    description: "Concept search via jg; falls back to symbols and literal text.",
    permission: "read",
    concurrent: true,
    args: z.object({
      query: z.string().trim().min(1).describe("Concept or identifier"),
      path: z.string().optional().describe("File/directory scope (default: the whole project)"),
    }),
  },
  impact: {
    name: "graph_impact",
    description: "Cached transitive callers/importers. No scan; not safety proof.",
    tier: "balanced",
    permission: "read",
    concurrent: true,
    args: z.object({ path: z.string().min(1).max(4096), depth: callDepth.describe("Default 2, or all") }),
  },
} as const
