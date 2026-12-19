import { marksFor, type Line } from "../ui/theme"
import { fit, spread } from "./deck"
import { looksLikePath } from "./new-chat-browse"
import { lineWidth, truncateEnd } from "./wrap"

/**
 * The "New chat" picker (docs/sidebar.md): the folders a chat can start in, drawn as the body of a modal card. The open folder comes
 * first, then the folders with recent sessions; typing filters them, and text that starts like a path (`/`, `~`, `./`, `../`) lists
 * directories from the disk instead, so a folder with no session yet can be chosen. Loaded by the first picker opened.
 */
export type FolderChoice = {
  directory: string
  label: string
  /** The folder as shown under the list: its path with the home folder as `~`. */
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
/** Folder rows the card shows at once (the picked row scrolls into view), and the fewest it keeps so the card does not jump while typing. */
const MAX_ROWS = 10
const MIN_ROWS = 6
/** The rows around the folder list: the devices, the field, the section label, a blank, the picked path and the keys. */
const CHROME_ROWS = 6

const baseName = (directory: string) => directory.replace(/\/+$/, "").split("/").pop() || directory
const tilde = (directory: string, home: string) => home && (directory === home || directory.startsWith(`${home}/`)) ? `~${directory.slice(home.length)}` : directory
/** The folder that holds a shown path, as shown (`~/code/`), empty for the top. */
const parentOf = (detail: string) => {
  const trimmed = detail.replace(/\/+$/, "")
  const cut = trimmed.lastIndexOf("/")
  return cut > 0 ? trimmed.slice(0, cut + 1) : ""
}

/** `text` cut from the left to `width` cells, so the end of a path (the part that tells folders apart) stays. */
const tail = (text: string, width: number) => {
  const cells = Array.from(text)
  return cells.length <= width ? text : width < 2 ? "" : `…${cells.slice(cells.length - width + 1).join("")}`
}

export { looksLikePath }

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
    if (found.create) rows.push({ directory: found.create, label: `+ create folder ${baseName(found.create)}`, detail: tilde(found.create, home), kind: "create" })
    for (const completion of completions.slice(closer)) add(completion.directory, completion.typed, completion.git)
    return rows.slice(0, MAX_CHOICES)
  }
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const kept = folders.filter((directory) => words.every((word) => directory.toLowerCase().includes(word)))
  const counts = new Map<string, number>()
  for (const directory of kept) counts.set(baseName(directory), (counts.get(baseName(directory)) ?? 0) + 1)
  const rows = kept.slice(0, MAX_CHOICES).map((directory): FolderChoice => ({
    directory,
    label: (counts.get(baseName(directory)) ?? 0) > 1 ? directory.replace(/\/+$/, "").split("/").filter(Boolean).slice(-2).join("/") : baseName(directory),
    detail: tilde(directory, home),
    kind: directory === opened ? "open" : "known",
  }))
  if (!words.length && browseRoot) rows.splice(Math.min(rows.length, 1), 0, { directory: browseRoot, label: "Browse folders…", detail: browseRoot, kind: "browse", typed: browseRoot })
  return rows
}

/** What a row says at its right end: the open folder, a git repository, the typed directory itself, where `Browse folders…` goes, a folder to make. */
const tagOf = (choice: FolderChoice): string =>
  choice.kind === "open" ? "open" : choice.kind === "browse" ? choice.detail : choice.kind === "create" ? "new" : choice.here ? choice.git ? "here · git" : "here" : choice.git ? "git" : ""

/**
 * The body of the picker's card, at most `room` rows of `inner` cells: the devices (the picked one filled, `tab` moves between them),
 * the field with the count, a label for what the list holds (recent folders, matches or the disk), the folders, the whole path of the
 * picked one and the keys. The list is a fixed height so the card does not jump while typing.
 */
export function renderNewChatBody({ devices, device, query, choices, selected, inner, room, ascii, confirming, browsing = looksLikePath(query) }: { devices: readonly string[]; device: number; query: string; choices: readonly FolderChoice[]; selected: number; inner: number; room: number; ascii?: boolean | undefined; confirming?: boolean | undefined; browsing?: boolean | undefined }): Line[] {
  const rows: Line[] = []
  const tabs: Line = devices.flatMap((name, index): Line => [{ text: ` ${truncateEnd(name, Math.max(6, Math.floor(inner / 2) - 4))} `, ...(index === device ? { fg: "text" as const, bg: "element" as const, bold: true } : { fg: "muted" as const }) }, { text: " " }])
  rows.push(spread(tabs, devices.length > 1 ? [{ text: "tab device", fg: "muted" }] : [], inner))
  rows.push(spread([{ text: "> ", fg: "muted" }, { text: truncateEnd(query, Math.max(1, inner - 8)), fg: "text" }, { text: " ", bg: "primary" }], [{ text: String(choices.length), fg: query && !choices.length ? "warning" : "muted" }], inner))
  rows.push([{ text: browsing ? "FOLDERS" : query ? "MATCHES" : "RECENT", fg: "muted", bold: true }])
  const list = Math.max(1, Math.min(Math.max(MIN_ROWS, Math.min(MAX_ROWS, choices.length)), room - CHROME_ROWS))
  const at = Math.max(0, Math.min(selected, choices.length - 1))
  const start = Math.max(0, Math.min(at - list + 1, choices.length - list))
  const shown = choices.slice(start, start + list)
  if (!choices.length) rows.push([{ text: browsing ? "No such directory" : query ? "No folder matches · type a path" : "No recent folder · type ~/ or a path", fg: "muted" }])
  for (const [offset, choice] of shown.entries()) {
    const picked = start + offset === at
    const tag = tagOf(choice)
    const right: Line = tag ? [{ text: truncateEnd(tag, Math.max(4, Math.floor(inner / 3))), fg: "muted" }] : []
    const space = Math.max(4, inner - 2 - lineWidth(right) - 1)
    const label = truncateEnd(choice.label, space)
    const parent = choice.kind === "known" || choice.kind === "open" ? tail(parentOf(choice.detail), Math.max(0, space - lineWidth([{ text: label }]) - 2)) : ""
    const row: Line = [
      { text: picked ? `${marksFor(ascii).pick} ` : "  ", fg: "muted" },
      ...spread([{ text: label, fg: picked || choice.kind === "open" ? "text" : "muted", bold: picked }, ...(parent ? [{ text: `  ${parent}`, fg: "muted" as const }] : [])], right, inner - 2),
    ]
    rows.push(picked ? fit(row, inner).map((span) => ({ ...span, bg: "element" as const })) : row)
  }
  while (rows.length < 3 + list) rows.push([])
  const current = choices[at]
  const detail = current ? current.detail : ""
  const cut = Array.from(detail)
  rows.push([])
  rows.push([{ text: cut.length > inner ? `…${cut.slice(cut.length - inner + 1).join("")}` : detail, fg: "muted" }])
  const keys = confirming ? "↵ again makes the folder · any other key cancels"
    : `${ascii ? "enter start  right in  left up" : "↵ start  → in  ← up"}${devices.length > 1 ? "  tab device" : ""}  esc`
  rows.push([{ text: truncateEnd(keys, inner), fg: confirming ? "warning" : "muted" }])
  return rows.slice(0, room)
}
