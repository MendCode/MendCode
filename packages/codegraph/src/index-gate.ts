import { existsSync, readdirSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { MAX_INDEXED_FILES } from "./types"
import { underAbsentMount } from "../../program/src/absent-mounts"

/** The home folder or a directory above it: indexing it would read every project and private file of the user for one lookup. */
export function holdsHome(cwd: string, home = homedir()): boolean {
  const holds = (above: string, below: string) => {
    const from = relative(above, below)
    return from === "" || (!from.startsWith("..") && !isAbsolute(from))
  }
  // A session's directory is stored resolved, while HOME may be spelled through a link (`/home` -> `/var/home`, `/tmp` -> `/private/tmp`).
  return holds(resolve(cwd), resolve(home)) || holds(realOrSame(cwd), realOrSame(home))
}

function realOrSame(dir: string): string {
  try {
    return realpathSync(dir)
  } catch {
    return resolve(dir)
  }
}

/**
 * Where the code graph indexes (docs/code-graph.md, "Where it indexes"). No question is asked and nothing is shown when a folder is
 * skipped but one short footer phrase. `auto` (the default) indexes a folder inside a git repository, or a project folder without
 * one (`PROJECT_MARKERS`), up to `AUTO_INDEX_MAX_FILES` source files; `on` indexes any folder, up to the indexer's own cap; `off` none.
 * Never the home folder, the root or a directory above them. A folder over its cap is indexed in part (walk.ts keeps the most recently
 * changed files), never refused for its size.
 */
export const GRAPH_INDEX_MODES = ["auto", "on", "off"] as const
export type GraphIndexMode = (typeof GRAPH_INDEX_MODES)[number]

/** Source files (after ignores) `auto` indexes at most; past it the graph is partial. `/graph on` raises it to `MAX_INDEXED_FILES`. */
export const AUTO_INDEX_MAX_FILES = 10_000

/** The file cap of a folder in this mode. */
export const indexCap = (mode: GraphIndexMode): number => (mode === "on" ? MAX_INDEXED_FILES : AUTO_INDEX_MAX_FILES)

/** Why a folder is not indexed, as the footer says it after `graph off · `. */
export const SKIP_REASONS = ["off", "home folder", "no git repo", "several repos"] as const
export type GraphSkipReason = (typeof SKIP_REASONS)[number]
export type GraphGate = { index: true } | { index: false; reason: GraphSkipReason }

const INDEX: GraphGate = { index: true }
const skip = (reason: GraphSkipReason): GraphGate => ({ index: false, reason })

/** The nearest directory at or above `dir` with a `.git` entry (a folder or a worktree's file), never the home folder or above it. */
export function gitRoot(dir: string, home = homedir()): string | undefined {
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (holdsHome(at, home)) return undefined
    if (existsSync(join(at, ".git"))) return at
    if (dirname(at) === at) return undefined
  }
}

/** Whether `dir` holds two or more git repositories among its direct children (a folder of projects, not one). */
function holdsRepos(dir: string): boolean {
  let found = 0
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules") continue
      if (existsSync(join(dir, entry.name, ".git")) && ++found >= 2) return true
    }
  } catch {
    return false
  }
  return false
}

/** Files at a folder's top that make it a project even without git: an agent's instructions or a build manifest. */
const PROJECT_MARKERS = ["AGENTS.md", "CLAUDE.md", "package.json", "go.mod", "Cargo.toml", "pyproject.toml", "setup.py", "requirements.txt", "pom.xml", "build.gradle", "build.gradle.kts", "Gemfile", "composer.json", "mix.exs", "deno.json", "Package.swift", "CMakeLists.txt", "Makefile", "platformio.ini"]

/** Whether `dir` itself holds a project marker (`PROJECT_MARKERS`). */
export function isProject(dir: string): boolean {
  return PROJECT_MARKERS.some((name) => existsSync(join(dir, name)))
}

/** The standard folders of a home (Downloads, Desktop…): a stray manifest dropped there does not make them a project (a project unpacked inside one still is). */
const PERSONAL_FOLDERS = new Set(["Downloads", "Desktop", "Documents", "Pictures", "Movies", "Music", "Videos", "Public", "Library", "OneDrive", "iCloud Drive"])

function personalFolder(dir: string, home: string): boolean {
  const from = relative(resolve(home), resolve(dir))
  return PERSONAL_FOLDERS.has(from)
}

export type IndexGate = {
  /** The verdict, from a few `stat` calls and no walk (undefined is kept in the type for callers that wait on a measurement). */
  peek(input: { cwd: string; mode: GraphIndexMode }): GraphGate | undefined
  /** The same verdict, for callers that await. */
  check(input: { cwd: string; mode: GraphIndexMode; signal?: AbortSignal | undefined }): Promise<GraphGate>
}

/**
 * The gate every start of indexing asks (a graph tool, the Galaxy panel's code mode) and the daemon asks before it lists the graph tools.
 * It never walks the folder: size is the indexer's cap, not a reason to refuse.
 */
export function createIndexGate(options: { home?: string | undefined } = {}): IndexGate {
  const home = options.home ?? homedir()

  function verdict(cwd: string, mode: GraphIndexMode): GraphGate {
    if (mode === "off") return skip("off")
    // A hub session's folder that is not on this machine: nothing to index, and every check below would cost 10 ms (absent-mounts.ts).
    if (underAbsentMount(cwd)) return skip("no git repo")
    if (holdsHome(cwd, home)) return skip("home folder")
    if (mode === "on") return INDEX
    if (gitRoot(cwd, home)) return INDEX
    if (holdsRepos(cwd)) return skip("several repos")
    // Unpacked or not yet committed source still says it is a project.
    return isProject(cwd) && !personalFolder(cwd, home) ? INDEX : skip("no git repo")
  }

  return {
    peek: ({ cwd, mode }) => verdict(resolve(cwd), mode),
    check: async ({ cwd, mode, signal }) => {
      signal?.throwIfAborted()
      return verdict(resolve(cwd), mode)
    },
  }
}
