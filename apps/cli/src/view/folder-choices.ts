import { foldText } from "@mendcode/protocol/wire"
import { looksLikePath } from "./folder-browse"

/**
 * The folders the "Go to" window (docs/sidebar.md) offers for a chat: the open folder first, then the ones with recent sessions; text
 * that starts like a path (`/`, `~`, `./`, `../`) lists directories from the disk instead, so a folder with no session yet can be
 * chosen. Loaded with the window.
 */
export type FolderChoice = {
  directory: string
  label: string
  /** The folder's path with the home folder as `~`. */
  detail: string
  kind: "open" | "known" | "path" | "browse" | "create"
  /** For a directory read from the disk (and the `Browse folders…` row): what Tab leaves in the field to walk into it. */
  typed?: string
  /** The folder is the top of a git repository. */
  git?: boolean
  /** The row is the directory the typed path itself names. */
  here?: boolean
}

const MAX_CHOICES = 60

export const baseName = (directory: string) => directory.replace(/\/+$/, "").split("/").pop() || directory
export const tilde = (directory: string, home: string) => home && (directory === home || directory.startsWith(`${home}/`)) ? `~${directory.slice(home.length)}` : directory

/** The name of each folder: its last part, with its parent's when two of them share it. */
export function folderLabels(folders: readonly string[]): string[] {
  const counts = new Map<string, number>()
  for (const directory of folders) counts.set(baseName(directory), (counts.get(baseName(directory)) ?? 0) + 1)
  return folders.map((directory) => (counts.get(baseName(directory)) ?? 0) > 1 ? directory.replace(/\/+$/, "").split("/").filter(Boolean).slice(-2).join("/") : baseName(directory))
}

/** What a typed path offers from the disk: the directory it names, those that continue it, and the folder it would create. */
export type BrowseFound = {
  typedDirectory?: string | undefined
  typedGit?: boolean | undefined
  completions?: ReadonlyArray<{ directory: string; typed: string; git?: boolean }>
  /** How many completions start with the typed name; the folder to create goes after them and before the looser matches. */
  prefixCount?: number | undefined
  create?: string | undefined
}

/**
 * The rows for what is typed. `folders` is the open folder first, then the others in the order to show. Not a path: the folders
 * whose path holds every typed word (names sharing a folder name told apart by their parent) and, with nothing typed, a
 * `Browse folders…` row after the first folder. A path: the typed directory itself, those that continue it and, for a name nothing
 * starts with, the folder to create (see `BrowseFound`).
 */
export function folderChoices({ folders, opened, query, home, browseRoot, ...found }: { folders: readonly string[]; opened?: string | undefined; query: string; home: string; browseRoot?: string | undefined } & BrowseFound): FolderChoice[] {
  if (looksLikePath(query)) {
    const seen = new Set<string>()
    const rows: FolderChoice[] = []
    const add = (directory: string, typed: string | undefined, git: boolean | undefined) => {
      if (seen.has(directory)) return
      seen.add(directory)
      rows.push({ directory, label: typed === undefined ? tilde(directory, home) : `${baseName(directory)}/`, detail: tilde(directory, home), kind: "path", ...(typed !== undefined ? { typed } : { here: true }), ...(git ? { git } : {}) })
    }
    if (found.typedDirectory) add(found.typedDirectory, undefined, found.typedGit)
    const completions = found.completions ?? []
    const closer = Math.min(found.prefixCount ?? completions.length, completions.length)
    for (const completion of completions.slice(0, closer)) add(completion.directory, completion.typed, completion.git)
    if (found.create) rows.push({ directory: found.create, label: `create folder ${baseName(found.create)}`, detail: tilde(found.create, home), kind: "create" })
    for (const completion of completions.slice(closer)) add(completion.directory, completion.typed, completion.git)
    return rows.slice(0, MAX_CHOICES)
  }
  const words = foldText(query).split(/\s+/).filter(Boolean)
  const kept = folders.filter((directory) => words.every((word) => foldText(directory).includes(word)))
  const labels = folderLabels(kept)
  const rows = kept.slice(0, MAX_CHOICES).map((directory, at): FolderChoice => ({ directory, label: labels[at]!, detail: tilde(directory, home), kind: directory === opened ? "open" : "known" }))
  if (!words.length && browseRoot) rows.splice(Math.min(rows.length, 1), 0, browseRow(browseRoot))
  return rows
}

/** The row that opens the folder where the projects live, ready to walk. */
export const browseRow = (root: string): FolderChoice => ({ directory: root, label: "Browse folders…", detail: root, kind: "browse", typed: root })
