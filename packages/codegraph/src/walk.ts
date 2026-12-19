import { readdir, readFile, realpath, stat } from "node:fs/promises"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { languageOf } from "./language"
import { cleanScope, inScope } from "./scope"
import { MAX_FILE_BYTES, type Language, type WorkspacePackage } from "./types"
import { workspacePackage } from "./workspace"

export type WalkedFile = { mtimeMs: number; ctimeMs: number; size: number; language: Language }
/**
 * `found`: source files the walk saw after every ignore, indexed or not (at most `maxFiles * FOUND_FACTOR`, `foundMore` past it: newer files may lie beyond).
 * Over `maxFiles` the most recently changed files are kept (`partial`), and `suggest` names the largest top folder that fits the cap,
 * what `/graph scope` could index whole.
 */
export type Walk = { files: Map<string, WalkedFile>; partial: boolean; packages: WorkspacePackage[]; found: number; foundMore: boolean; suggest?: string | undefined }

const SKIPPED_DIRS: ReadonlySet<string> = new Set(["node_modules", ".git", "dist", "build", "graft", "__pycache__", "coverage", "bower_components"])
/** Directories skipped only next to the manifest that makes them vendored or build output (`vendor` beside `go.mod`, `target` beside `Cargo.toml`). */
const MANIFEST_DIRS: ReadonlyMap<string, readonly string[]> = new Map([["target", ["Cargo.toml"]], ["vendor", ["go.mod", "composer.json", "Gemfile"]], ["Pods", ["Podfile"]]])
/** The walk looks for the newest files in this many times the cap and no further, so a lookup's walk stays bounded; a folder that big reads `found` as a lower bound. */
export const FOUND_FACTOR = 10

type Ignore = { glob: Bun.Glob; anchored: boolean; dirOnly: boolean; negated: boolean; base: string; /** From a `.graphignore`: about the graph, not about git, so it holds inside a nested repository too. */ graph?: true }

/** Ordered gitignore rules, relative to the directory containing the ignore file. */
export function parseGitignore(text: string, base = ""): Ignore[] {
  const rules: Ignore[] = []
  for (const raw of text.split("\n")) {
    let line = raw.replace(/\r$/, "").replace(/(?<!\\) +$/, "")
    if (line === "" || line.startsWith("#")) continue
    const negated = line.startsWith("!")
    if (negated) line = line.slice(1)
    // Bun treats a leading ! as glob negation too; git's escaped ! must stay literal.
    if (line.startsWith("!")) line = `\\${line}`
    const dirOnly = line.endsWith("/")
    if (dirOnly) line = line.slice(0, -1)
    const anchored = line.startsWith("/") || line.includes("/")
    if (line.startsWith("/")) line = line.slice(1)
    if (line === "") continue
    rules.push({ glob: new Bun.Glob(line), anchored, dirOnly, negated, base })
  }
  return rules
}

function ignored({ rules, rel, name, isDir }: { rules: Ignore[]; rel: string; name: string; isDir: boolean }): boolean {
  let result = false
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue
    if (rule.base && !rel.startsWith(`${rule.base}/`)) continue
    const scoped = rule.base ? rel.slice(rule.base.length + 1) : rel
    if (rule.glob.match(rule.anchored ? scoped : name)) result = !rule.negated
  }
  return result
}

/** Files of one directory stated at once. */
const STAT_BATCH = 256

const under = (path: string, root: string) => {
  const from = relative(root, path)
  return from === "" || (!from.startsWith("..") && !isAbsolute(from))
}

/** What a `.git` entry says about its folder: a linked worktree of the repository at `main`, or a repository of its own (`origin` from its config). */
type RepoKind = { worktree: string } | { origin: string | undefined; main: string }

async function repoKind(dir: string): Promise<RepoKind | undefined> {
  const git = join(dir, ".git")
  const info = await stat(git).catch(() => undefined)
  if (!info) return undefined
  if (info.isFile()) {
    const text = await readFile(git, "utf8").catch(() => "")
    const target = /^gitdir:\s*(.+)$/m.exec(text)?.[1]?.trim()
    if (!target) return undefined
    const gitdir = resolve(dir, target)
    // `<main>/.git/worktrees/<name>`: a linked worktree; `.git/modules/<name>` (a submodule) is a checkout of its own.
    const linked = /^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+[\\/]?$/.exec(gitdir)
    return linked ? { worktree: linked[1]! } : { origin: undefined, main: dir }
  }
  const config = await readFile(join(git, "config"), "utf8").catch(() => "")
  const origin = /\[remote "origin"\][^[]*?\burl\s*=\s*(\S+)/.exec(config)?.[1]
  return { origin, main: dir }
}

/** The repository the walked folder itself belongs to (it, or the nearest folder above with a `.git`), so copies of it inside are known as copies. */
async function ownRepo(cwd: string): Promise<RepoKind | undefined> {
  for (let at = cwd, depth = 0; depth < 32; at = dirname(at), depth++) {
    const kind = await repoKind(at)
    if (kind) return kind
    if (dirname(at) === at) return undefined
  }
  return undefined
}

/** A bounded min-heap of the newest files, by change time then walk order: what an over-cap walk keeps. */
type Kept = { rel: string; file: WalkedFile; order: number; touched: number }
const older = (a: Kept, b: Kept) => a.touched < b.touched || (a.touched === b.touched && a.order > b.order)
function heapPush(heap: Kept[], item: Kept) {
  heap.push(item)
  for (let i = heap.length - 1; i > 0;) {
    const up = (i - 1) >> 1
    if (!older(heap[i]!, heap[up]!)) break
    ;[heap[i], heap[up]] = [heap[up]!, heap[i]!]
    i = up
  }
}
function heapReplaceTop(heap: Kept[], item: Kept) {
  heap[0] = item
  for (let i = 0; ;) {
    const l = 2 * i + 1
    const r = l + 1
    let least = i
    if (l < heap.length && older(heap[l]!, heap[least]!)) least = l
    if (r < heap.length && older(heap[r]!, heap[least]!)) least = r
    if (least === i) break
    ;[heap[i], heap[least]] = [heap[least]!, heap[i]!]
    i = least
  }
}

/**
 * Deterministic source walk; excluded directories are never followed, including symlinks. Real source only: linked worktrees and second
 * checkouts of a repository already in the walk are not entered, and `.gitignore`, `.graphignore` and a repository's `.git/info/exclude`
 * are read. Over `maxFiles`, the most recently changed files are kept, in walk order.
 */
export async function walkProject({ cwd, signal, maxFiles, scope: rawScope }: { cwd: string; signal: AbortSignal; maxFiles: number; scope?: readonly string[] | undefined }): Promise<Walk> {
  const scope = cleanScope(rawScope)
  const root = await realpath(cwd).catch(() => resolve(cwd))
  const heap: Kept[] = []
  const packages: WorkspacePackage[] = []
  const tops = new Map<string, number>()
  let partial = false
  let found = 0
  let foundMore = false
  const stopAt = maxFiles * FOUND_FACTOR
  // Repositories already walked, by folder and by origin: a worktree of one, or a second clone of one, is a copy, not more source.
  const mains = new Set<string>()
  const origins = new Set<string>()
  const own = await ownRepo(root)
  if (own) {
    if ("worktree" in own) mains.add(await realpath(own.worktree).catch(() => resolve(own.worktree)))
    else { mains.add(own.main); if (own.origin) origins.add(own.origin) }
  }
  const pending: Array<{ dir: string; rules: Ignore[] }> = [{ dir: "", rules: [] }]
  walk: while (pending.length > 0) {
    if (signal.aborted) throw new DOMException("aborted", "AbortError")
    const { dir: relDir, rules: inherited } = pending.pop()!
    const entries = await readdir(join(cwd, relDir), { withFileTypes: true }).catch(() => undefined)
    if (!entries) { partial = true; continue }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    const names = new Set(entries.map((entry) => entry.name))
    let base = inherited
    // A checkout the scope names is wanted itself, copy or not.
    const named = scope.some((entry) => entry === relDir || entry.startsWith(`${relDir}/`))
    if (relDir !== "" && names.has(".git")) {
      const kind = await repoKind(join(root, relDir))
      if (kind && "worktree" in kind) {
        const main = await realpath(kind.worktree).catch(() => resolve(kind.worktree))
        // Its main checkout is indexed in its place, unless the scope leaves that one out.
        if (!named && (mains.has(main) || under(main, root) && inScope(scope, relative(root, main).replaceAll("\\", "/"), true))) continue
        mains.add(main)
      } else if (kind) {
        if (!named && kind.origin && origins.has(kind.origin)) continue
        if (kind.origin) origins.add(kind.origin)
        mains.add(kind.main)
      }
    }
    const readRules = async (file: string, ruleBase: string) => (names.has(file) || file.includes("/")
      ? parseGitignore(await readFile(join(cwd, relDir, file), "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT" && error.code !== "ENOTDIR") partial = true; return "" }), ruleBase) : [])
    // A repository's own excludes apply from its top, like its root .gitignore.
    if (names.has(".git")) base = [...base, ...(await readRules(".git/info/exclude", relDir))]
    const rules = [...base, ...(await readRules(".gitignore", relDir)), ...(await readRules(".graphignore", relDir)).map((rule) => ({ ...rule, graph: true as const }))]
    const graphRules = rules.filter((rule) => rule.graph)
    if (names.has("package.json")) {
      const manifest = join(cwd, relDir, "package.json")
      const info = await stat(manifest).catch(() => undefined)
      if (info?.isFile() && info.size <= MAX_FILE_BYTES) {
        const pkg = workspacePackage(await readFile(manifest, "utf8").catch(() => ""), relDir)
        if (pkg) packages.push(pkg)
      }
    }
    // Followed in name order, a nested repository among the others: of two checkouts of one repository the first by name is indexed.
    const subdirs: Array<{ dir: string; rules: Ignore[] }> = []
    const sources: Array<{ rel: string; language: Language }> = []
    for (const entry of entries) {
      if (signal.aborted) throw new DOMException("aborted", "AbortError")
      const rel = relDir === "" ? entry.name : `${relDir}/${entry.name}`
      if (entry.isDirectory()) {
        if (SKIPPED_DIRS.has(entry.name) || entry.name.startsWith(".") || MANIFEST_DIRS.get(entry.name)?.some((manifest) => names.has(manifest))) continue
        if (!inScope(scope, rel, true)) continue
        if (ignored({ rules, rel, name: entry.name, isDir: true })) {
          // A repository of its own that the outer one ignores (a workspace holding the app's repo) is still the user's code:
          // it is walked under its own ignore files, as git reads it, not skipped as if it were build output. A `.graphignore` means it.
          if (!ignored({ rules: graphRules, rel, name: entry.name, isDir: true }) && await stat(join(cwd, rel, ".git")).then(() => true, () => false)) subdirs.push({ dir: rel, rules: graphRules })
          continue
        }
        subdirs.push({ dir: rel, rules })
        continue
      }
      if (!entry.isFile()) continue
      const language = languageOf(entry.name)
      if (!language || entry.name.includes(".min.")) continue
      if (!inScope(scope, rel, false)) continue
      if (ignored({ rules, rel, name: entry.name, isDir: false })) continue
      sources.push({ rel, language })
    }
    // One directory's files are stated together, some at a time: the walk's time is mostly these calls, and a huge folder stops at the limit.
    let infos: Array<{ size: number; mtimeMs: number; ctimeMs: number } | undefined> = []
    for (const [index, { rel, language }] of sources.entries()) {
      if (index % STAT_BATCH === 0) infos = await Promise.all(sources.slice(index, index + STAT_BATCH).map((source) => stat(join(cwd, source.rel)).catch(() => undefined)))
      const info = infos[index % STAT_BATCH]
      if (!info || info.size > MAX_FILE_BYTES) { partial = true; continue }
      if (found >= stopAt) { foundMore = true; partial = true; break walk }
      found++
      const top = rel.includes("/") ? rel.slice(0, rel.indexOf("/")) : ""
      tops.set(top, (tops.get(top) ?? 0) + 1)
      const kept: Kept = { rel, file: { mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, size: info.size, language }, order: found, touched: Math.max(info.mtimeMs, info.ctimeMs) }
      if (heap.length < maxFiles) heapPush(heap, kept)
      else {
        partial = true
        if (maxFiles > 0 && older(heap[0]!, kept)) heapReplaceTop(heap, kept)
      }
    }
    for (let i = subdirs.length - 1; i >= 0; i--) pending.push(subdirs[i]!)
  }
  heap.sort((a, b) => a.order - b.order)
  const files = new Map(heap.map((item) => [item.rel, item.file] as const))
  let suggest: string | undefined
  if (found > maxFiles) {
    let best = 0
    for (const [top, count] of tops) if (top && count <= maxFiles && count > best) { best = count; suggest = top }
  }
  return { files, partial, packages, found, foundMore, ...(suggest ? { suggest } : {}) }
}
