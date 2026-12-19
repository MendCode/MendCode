import { existsSync } from "node:fs"
import { readdir } from "node:fs/promises"
import { join } from "node:path"

const AGENT_FILES_MAX = 60
const HEAD_BYTES = 4096

/**
 * Whether any bot exists on this machine, answered without asking the daemon for its list: an agent file of the user's own with a
 * `bot:` block, or a Hermes folder (every Hermes profile is a bot). Run once after start by a module that is never in the start-up
 * graph; a machine with neither never loads the bots module.
 */
export async function probeBots(input: { dataDir?: string | undefined; hermesHome?: string | undefined }): Promise<boolean> {
  if (input.hermesHome && existsSync(input.hermesHome)) return true
  if (!input.dataDir) return false
  const folder = join(input.dataDir, "agents")
  const names = await readdir(folder).catch(() => [] as string[])
  for (const name of names.filter((file) => file.endsWith(".md")).slice(0, AGENT_FILES_MAX)) {
    const head = await Bun.file(join(folder, name)).slice(0, HEAD_BYTES).text().catch(() => "")
    if (/^bot:/m.test(head)) return true
  }
  return false
}
