import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import type { Blueprint, BlueprintDocument, BlueprintStatus } from "@mendcode/protocol"

/**
 * Blueprint drafts on disk (docs/blueprints.md): `.mendcode/specs/<name>/idea.md` of the project, the folder MendCode Space keeps its
 * specs in, so the app and the terminal show the same documents. Loaded with the first draft or list, never at start.
 */
export const BLUEPRINT_ROOT = ".mendcode/specs"
const FILE = "idea.md"
const NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,79}$/
const MAX_BYTES = 256 * 1024
const MAX_LISTED = 100
const STATUSES: readonly BlueprintStatus[] = ["draft", "planned", "building"]
const HEADINGS = { decided: "## Decided", open: "## Left to decide", dropped: "## Dropped" } as const

const HEADER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/

const line = (text: string) => text.replace(/\s+/g, " ").trim()
/** A paragraph line that would read back as a heading or the header's fence gets a backslash before it, also one that already has some, so reading takes off exactly that one. */
const paragraph = (text: string) => text.trim().split(/\r?\n/).map((row) => row.replace(/^(\s*)(?=\\*(?:#|---))/, "$1\\")).join("\n")

const ownRows = (header: string | undefined) => (header ?? "").split(/\r?\n/).filter((row) => row.trim() && !/^(?:status|session):/.test(row))

/** `header` and `rest`: what a person added to the file that is no part of the document (`parseBlueprint`); it is written back as it was. */
export function blueprintMarkdown(input: { document: BlueprintDocument; status: BlueprintStatus; sessionId?: string; header?: string[]; rest?: string }): string {
  const { document } = input
  const section = (heading: string, rows: string[]) => (rows.length ? [heading, "", ...rows.map((row) => `- ${row}`), ""] : [])
  return [
    "---", `status: ${input.status}`, ...(input.sessionId ? [`session: ${input.sessionId}`] : []), ...(input.header ?? []), "---", "",
    `# ${line(document.title)}`, "", paragraph(document.idea), "",
    ...section(HEADINGS.decided, document.decided.map(line)),
    ...section(HEADINGS.open, document.open.map(line)),
    ...section(HEADINGS.dropped, document.dropped.map((entry) => `${line(entry.what)} — ${line(entry.why)}`)),
    ...(input.rest ? [input.rest, ""] : []),
  ].join("\n")
}

/**
 * Reads a draft back, also one a person edited by hand; nothing throws. In a section every line counts, listed or not, so a question
 * written as plain text is still a question. A section it does not know is kept whole in `rest`, header lines of their own in `header`.
 */
export function parseBlueprint(text: string): { document: BlueprintDocument; status: BlueprintStatus; sessionId?: string; header?: string[]; rest?: string } {
  const header = HEADER.exec(text)
  const field = (name: string) => new RegExp(`^${name}:[ \\t]*(.+?)[ \\t]*$`, "m").exec(header?.[1] ?? "")?.[1]
  const document: BlueprintDocument = { title: "", idea: "", decided: [], open: [], dropped: [] }
  const idea: string[] = [], rest: string[] = [], rows: Record<keyof typeof HEADINGS, string[]> = { decided: [], open: [], dropped: [] }
  let section: keyof typeof HEADINGS | "rest" | undefined
  let ended = true, group: string | undefined, name = ""
  const known = (row: string) => {
    const title = /^#{1,6}\s+(.*?)[\s:#]*$/.exec(row)?.[1]?.toLowerCase()
    return (Object.keys(HEADINGS) as (keyof typeof HEADINGS)[]).find((key) => HEADINGS[key].slice(3).toLowerCase() === title)
  }
  // A heading inside a section names the entries under it; one with none under it is an entry itself.
  const closeGroup = () => { if (group !== undefined && section && section !== "rest") rows[section].push(group); group = undefined }
  for (const raw of text.slice(header?.[0].length ?? 0).split(/\r?\n/)) {
    // Up to three spaces before a heading are still a heading in Markdown; more make it code.
    const row = raw.replace(/^ {1,3}(?=#{1,6}\s)/, "")
    if (!document.title && /^# \S/.test(row)) { document.title = row.slice(2).trim(); continue }
    const heading = known(row)
    if (heading) { closeGroup(); section = heading; name = ""; ended = true; continue }
    const inner = section && section !== "rest" ? /^#{3,6}\s+(\S.*?)[\s#]*$/.exec(row)?.[1] : undefined
    if (inner) { closeGroup(); group = inner; name = `${inner.replace(/:$/, "")}: `; ended = true; continue }
    if (/^#{1,6}\s+\S/.test(row)) { closeGroup(); section = "rest" }
    if (section === "rest") { rest.push(row); continue }
    if (!section) { idea.push(row.replace(/^(\s*)\\(?=\\*(?:#|---))/, "$1")); continue }
    if (!row.trim()) { ended = true; continue }
    const entry = /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/.exec(row)?.[1]?.trim()
    const list = rows[section]
    // A line that goes on from the entry above it is part of that entry.
    if (entry || ended) { list.push(name + (entry ?? row.trim())); group = undefined }
    else list[list.length - 1] += ` ${row.trim()}`
    ended = false
  }
  closeGroup()
  document.decided = rows.decided
  document.open = rows.open
  document.dropped = rows.dropped.map((entry) => {
    const at = entry.indexOf(" — ")
    return at < 0 ? { what: entry, why: "" } : { what: entry.slice(0, at), why: entry.slice(at + 3) }
  })
  document.idea = idea.join("\n").trim()
  const status = STATUSES.find((known) => known === field("status")) ?? "draft"
  const sessionId = field("session")
  const own = ownRows(header?.[1])
  const kept = rest.join("\n").trim()
  return { document, status, ...(sessionId ? { sessionId } : {}), ...(own.length ? { header: own } : {}), ...(kept ? { rest: kept } : {}) }
}

const slugOf = (title: string) => title.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/, "") || "idea"

/** The folder of a blueprint inside `directory`. No part of it may be a link, so nothing outside the project is read or written. */
function inside(directory: string, relative: string): string {
  let at = directory
  for (const part of relative.split("/")) {
    at = path.join(at, part)
    if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("a blueprint cannot be kept behind a link")
  }
  return at
}

const folderOf = (directory: string, relative: string) => {
  const name = relative.startsWith(`${BLUEPRINT_ROOT}/`) ? relative.slice(BLUEPRINT_ROOT.length + 1) : ""
  if (!NAME.test(name)) throw new Error("choose a blueprint of this project")
  return inside(directory, relative)
}

export function readBlueprint(directory: string, relative: string): Blueprint | undefined {
  folderOf(directory, relative)
  const file = inside(directory, `${relative}/${FILE}`)
  const info = lstatSync(file, { throwIfNoEntry: false })
  if (!info?.isFile() || info.size > MAX_BYTES) return undefined
  const read = parseBlueprint(readFileSync(file, "utf8"))
  return { path: relative, updatedAt: Math.round(info.mtimeMs), status: read.status, ...(read.sessionId ? { sessionId: read.sessionId } : {}), ...read.document, title: read.document.title || path.basename(relative) }
}

/** The project's drafts, newest first. A folder with no draft (a spec the app wrote) is not one. */
export function listBlueprints(directory: string): Blueprint[] {
  let names: string[]
  try { names = readdirSync(inside(directory, BLUEPRINT_ROOT)) } catch { return [] }
  // Ordered by the file's time first, so only what is returned is read.
  const newest = names.filter((name) => NAME.test(name)).flatMap((name) => {
    // A plain file among the folders throws here.
    try {
      const info = lstatSync(path.join(directory, BLUEPRINT_ROOT, name, FILE), { throwIfNoEntry: false })
      return info?.isFile() ? [{ name, at: info.mtimeMs }] : []
    } catch { return [] }
  }).sort((a, b) => b.at - a.at)
  const listed: Blueprint[] = []
  for (const { name } of newest) {
    if (listed.length === MAX_LISTED) break
    try {
      const read = readBlueprint(directory, `${BLUEPRINT_ROOT}/${name}`)
      if (read) listed.push(read)
    } catch { /* not one that can be read */ }
  }
  return listed
}

/** Writes a draft whole; without `path` it gets a folder of its own named after its title. Returns where it is. */
export function writeBlueprint(input: { directory: string; path?: string | undefined; document: BlueprintDocument; status: BlueprintStatus; sessionId?: string | undefined }): string {
  let relative = input.path
  if (!relative) {
    const slug = slugOf(input.document.title)
    for (let count = 1; !relative; count++) {
      const candidate = `${BLUEPRINT_ROOT}/${count === 1 ? slug : `${slug}-${count}`}`
      if (!existsSync(path.join(input.directory, candidate))) relative = candidate
    }
  }
  const folder = folderOf(input.directory, relative)
  mkdirSync(folder, { recursive: true })
  const file = inside(input.directory, `${relative}/${FILE}`)
  const { header, rest } = existsSync(file) ? parseBlueprint(readFileSync(file, "utf8")) : {}
  const text = blueprintMarkdown({ document: input.document, status: input.status, ...(input.sessionId ? { sessionId: input.sessionId } : {}), ...(header ? { header } : {}), ...(rest ? { rest } : {}) })
  // What a person added is kept, so the whole can pass what is read back.
  if (Buffer.byteLength(text, "utf8") > MAX_BYTES) throw new Error("the blueprint would pass 256 KiB and could not be read back: shorten idea.md")
  replace(file, text)
  return relative
}

function replace(file: string, text: string) {
  const next = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(next, text, { flag: "wx" })
    renameSync(next, file)
  } catch (error) {
    rmSync(next, { force: true })
    throw error
  }
}

/** Changes only what the header says of a draft: its text stays as the person or the model left it. */
export function markBlueprint(input: { directory: string; path: string; status: BlueprintStatus; sessionId?: string | undefined }) {
  folderOf(input.directory, input.path)
  const file = inside(input.directory, `${input.path}/${FILE}`)
  const text = readFileSync(file, "utf8")
  const header = HEADER.exec(text)
  const own = ownRows(header?.[1])
  const rows = ["---", `status: ${input.status}`, ...(input.sessionId ? [`session: ${input.sessionId}`] : []), ...own, "---", ""]
  replace(file, `${rows.join("\n")}${header ? text.slice(header[0].length) : `\n${text}`}`)
}

/** What the buttons send as the user's message: the document is the brief, so a chat that was compacted or resumed works from it. */
export const planMessage = (at: string) => `Write the implementation plan for the idea in ${at}/${FILE}. Read that file first: follow what is under "Decided", do not bring back what is under "Dropped", then submit the plan for review.`
export const buildMessage = (at: string) => `Build the idea in ${at}/${FILE}. Read that file first: follow what is under "Decided" and do not bring back what is under "Dropped".`
