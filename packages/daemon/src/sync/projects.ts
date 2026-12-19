import { existsSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import type { SyncProjectRef } from "@mendcode/protocol"
import { applyPathRule, gitIdentity, invertPathRules, mapProject, type PathRule, type ProjectIdentity, type RemoteRepo } from "../project-identity"

const MAX_KNOWN = 2000
/** The usual folders of clones in a home folder, looked in for a project no chat has used yet. */
export const CODE_FOLDERS = ["Code", "code", "projects", "Projects", "src", "work", "dev", "repos", "git"]
export const homeCodeRoots = (home: string = homedir()) => CODE_FOLDERS.map((name) => path.join(home, name))
/** A project of the other machine missing here makes the index look again, but not more often than this. */
const RESCAN_MS = 60_000

/**
 * Where the projects of the other machine are on this one: an explicit `pathMap` rule, then a clone with the same git remote
 * (and the same path inside it), then the same path if it exists here. Identities are read from git once per folder and kept.
 */
export function createProjectIndex(input: { directories: () => string[]; rules: readonly PathRule[]; now: () => number; codeRoots?: () => string[] }) {
  const identities = new Map<string, Promise<ProjectIdentity>>()
  let repos: Promise<RemoteRepo[]> | undefined
  let scannedAt = 0
  const remoteToLocal = invertPathRules(input.rules)
  function identity(directory: string) {
    let known = identities.get(directory)
    if (!known) {
      if (identities.size >= MAX_KNOWN) identities.delete(identities.keys().next().value!)
      identities.set(directory, (known = gitIdentity(directory)))
    }
    return known
  }
  async function localRepos(fresh: boolean) {
    if (!repos || fresh && input.now() - scannedAt > RESCAN_MS) {
      scannedAt = input.now()
      repos = Promise.all([...new Set(input.directories())].filter((directory) => existsSync(directory)).slice(0, 500).map(identity))
        .then((all) => [...new Map(all.filter((item) => item.top && item.url).map((item) => [item.top!, { top: item.top!, url: item.url! }])).values()])
    }
    return repos
  }
  /**
   * A clone no chat has used yet: a folder named like the repository directly inside one of the code folders (`~/Code/shop` for
   * `github.com/org/shop`, any letter case), kept only when its git remote is that project. Only those few folders are read.
   */
  async function findInCodeRoots(id: string, rel: string): Promise<string | undefined> {
    const name = id.split("/").at(-1)!.toLowerCase()
    for (const root of input.codeRoots?.() ?? []) {
      let entries: string[]
      try { entries = readdirSync(root) } catch { continue }
      for (const entry of entries.filter((candidate) => candidate.toLowerCase() === name)) {
        const found = await identity(path.join(root, entry))
        if (found.id === id && found.top) return rel ? path.join(found.top, rel) : found.top
      }
    }
    return undefined
  }
  return {
    /** How the other machine can find this folder's project. */
    async ref(directory: string): Promise<SyncProjectRef | undefined> {
      if (!existsSync(directory)) return undefined
      const found = await identity(directory)
      return found.id ? { id: found.id, rel: found.rel } : undefined
    },
    /** This machine's folder for a folder of the other machine; `mapped: false` when the project is not here. */
    async resolve(remote: { directory: string; project?: SyncProjectRef }): Promise<{ directory: string; mapped: boolean }> {
      const ruled = applyPathRule(remote.directory, remoteToLocal)
      if (ruled) return { directory: ruled, mapped: true }
      if (remote.project) {
        const project = { directory: remote.directory, id: remote.project.id, rel: remote.project.rel }
        for (const fresh of [false, true]) {
          const mapping = mapProject({ project, rules: [], repos: await localRepos(fresh), cloneMissing: false, cloneRoot: "" })
          if (mapping.directory !== undefined) return { directory: mapping.directory, mapped: true }
        }
        const cloned = await findInCodeRoots(project.id, project.rel)
        if (cloned) return { directory: cloned, mapped: true }
      }
      return { directory: remote.directory, mapped: existsSync(remote.directory) }
    },
    /** The other machine's folder for a folder here, by explicit rule only (the other side resolves the project itself). */
    toRemote: (directory: string) => applyPathRule(directory, input.rules) ?? directory,
  }
}
export type ProjectIndex = ReturnType<typeof createProjectIndex>
