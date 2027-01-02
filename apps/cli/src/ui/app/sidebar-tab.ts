import * as fs from "node:fs"
import * as path from "node:path"

export const sidebarTabPath = (dataDir: string) => path.join(dataDir, "tui", "sidebar-tab.json")

export function readSidebarTab(dataDir: string | undefined): boolean {
  if (!dataDir) return false
  try {
    const saved: unknown = JSON.parse(fs.readFileSync(sidebarTabPath(dataDir), "utf8"))
    return typeof saved === "object" && saved !== null && "tab" in saved && saved.tab === "recent"
  } catch {
    return false
  }
}

export function writeSidebarTab(dataDir: string | undefined, recent: boolean): { ok: true } | { ok: false; error: string } {
  if (!dataDir) return { ok: true }
  const file = sidebarTabPath(dataDir)
  const temp = `${file}.${process.pid}.tmp`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(temp, `${JSON.stringify({ tab: recent ? "recent" : "all" })}\n`)
    fs.renameSync(temp, file)
    return { ok: true }
  } catch (error) {
    let reason = error instanceof Error ? error.message : String(error)
    try {
      fs.rmSync(temp, { force: true })
    } catch (cleanup) {
      reason += `; could not remove ${temp}: ${cleanup instanceof Error ? cleanup.message : String(cleanup)}`
    }
    return { ok: false, error: `[TUI]: could not save ${file}: ${reason}` }
  }
}
