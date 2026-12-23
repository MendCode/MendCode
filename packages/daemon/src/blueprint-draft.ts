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

const line = (text: string) => text.replace(/\s+/g, " ").trim()
/** A paragraph line that would read back as a heading or the header's fence is indented by a backslash. */
const paragraph = (text: string) => text.trim().split(/\r?\n/).map((row) => (/^(?:#|---)/.test(row) ? `\\${row}` : row)).join("\n")

export function blueprintMarkdown(input: { document: BlueprintDocument; status: BlueprintStatus; sessionId?: string }): string {
  const { document } = input
  const section = (heading: string, rows: string[]) => (rows.length ? [heading, "", ...rows.map((row) => `- ${row}`), ""] : [])
  return [
    "---", `status: ${input.status}`, ...(input.sessionId ? [`session: ${input.sessionId}`] : []), "---", "",
    `# ${line(document.title)}`, "", paragraph(document.idea), "",
    ...section(HEADINGS.decided, document.decided.map(line)),
    ...section(HEADINGS.open, document.open.map(line)),
    ...section(HEADINGS.dropped, document.dropped.map((entry) => `${line(entry.what)} — ${line(entry.why)}`)),
  ].join("\n")
}

/** Reads a draft back, also one a person edited by hand: what it does not know stays in the paragraph, nothing throws. */
export function parseBlueprint(text: string): { document: BlueprintDocument; status: BlueprintStatus; sessionId?: string } {
  const header = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  const field = (name: string) => new RegExp(`^${name}:[ \\t]*(.+?)[ \\t]*$`, "m").exec(header?.[1] ?? "")?.[1]
  const document: BlueprintDocument = { title: "", idea: "", decided: [], open: [], dropped: [] }
  const idea: string[] = []
  let section: keyof typeof HEADINGS | undefined
  for (const row of text.slice(header?.[0].length ?? 0).split(/\r?\n/)) {
    if (!document.title && /^# \S/.test(row)) { document.title = row.slice(2).trim(); continue }
    const heading = (Object.keys(HEADINGS) as (keyof typeof HEADINGS)[]).find((key) => HEADINGS[key].toLowerCase() === row.trim().toLowerCase())
    if (heading) { section = heading; continue }
    const entry = section ? /^\s*[-*]\s+(.+)$/.exec(row)?.[1]?.trim() : undefined
    if (section === "dropped" && entry) {
      const at = entry.indexOf(" — ")
      document.dropped.push(at < 0 ? { what: entry, why: "" } : { what: entry.slice(0, at), why: entry.slice(at + 3) })
    } else if (section && section !== "dropped" && entry) document[section].push(entry)
    else if (!section) idea.push(row.replace(/^\\(?=#|---)/, ""))
  }
  document.idea = idea.join("\n").trim()
  const status = STATUSES.find((known) => known === field("status")) ?? "draft"
  const sessionId = field("session")
  return { document, status, ...(sessionId ? { sessionId } : {}) }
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
  return names.filter((name) => NAME.test(name)).flatMap((name) => {
    try { return readBlueprint(directory, `${BLUEPRINT_ROOT}/${name}`) ?? [] } catch { return [] }
  }).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_LISTED)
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
  const next = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(next, blueprintMarkdown({ document: input.document, status: input.status, ...(input.sessionId ? { sessionId: input.sessionId } : {}) }), { flag: "wx" })
    renameSync(next, file)
  } catch (error) {
    rmSync(next, { force: true })
    throw error
  }
  return relative
}

/** What the buttons send as the user's message: the document is the brief, so a chat that was compacted or resumed works from it. */
export const planMessage = (at: string) => `Write the implementation plan for the idea in ${at}/${FILE}. Read that file first: follow what is under "Decided", do not bring back what is under "Dropped", then submit the plan for review.`
export const buildMessage = (at: string) => `Build the idea in ${at}/${FILE}. Read that file first: follow what is under "Decided" and do not bring back what is under "Dropped".`
