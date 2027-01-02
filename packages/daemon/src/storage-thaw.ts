import { lstat, readdir, realpath, statfs } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"
import { isDefaultDataDir } from "@mendcode/program/data-dir"
import { openStore } from "@mendcode/store"
import { claudeRestoreBytes, restoreClaudeSession } from "./claude-cold/pack"

async function volume(folder: string) {
  let at = path.resolve(folder)
  for (;;) {
    try {
      const info = await lstat(at)
      if (!info.isDirectory()) throw new Error("[COLD]: unsafe restore directory")
      const disk = await statfs(at)
      return { dev: info.dev, free: disk.bavail * disk.bsize }
    } catch (error) {
      const parent = path.dirname(at)
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === at) throw error
      at = parent
    }
  }
}

export function requireSpace(free: number, needed: number) {
  if (!Number.isSafeInteger(needed) || needed < 0 || !Number.isFinite(free) || free < needed + 64 * 1024 ** 2) {
    throw new Error(`[COLD]: insufficient free space for restore (${needed} bytes plus 64 MiB reserve)`)
  }
}

/** The CLI opens the real store once, with its writer lock, never alongside a running daemon. */
export async function thawStorage(dir: string) {
  const database = await lstat(path.join(dir, "mendd.db"))
  if (!database.isFile() || database.nlink !== 1) throw new Error("[COLD]: expected a regular database")
  const store = openStore({ dir, deferFileCheck: true, warn: message => console.warn(message) })
  try {
    const coldDir = path.join(dir, "claude-cold")
    const home = process.env.MENDCODE_FOREIGN_HOME || (isDefaultDataDir(dir) ? homedir() : undefined)
    const claudeHome = process.env.CLAUDE_CONFIG_DIR?.trim() || (home && path.join(home, ".claude"))
    const projectsDir = claudeHome ? path.join(claudeHome, "projects") : ""
    const names = await readdir(coldDir).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return [] as string[]; throw error })
    const ids = new Set(names.filter(name => /\.mzc(?:\.pending|\.lock)?$/.test(name)).map(name => name.replace(/\.mzc(?:\.pending|\.lock)?$/, "")))
    const withTemps = new Set<string>()
    for (const name of names) {
      const temp = /^\.([\w-]{1,160})-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.tmp$/.exec(name)
      if (temp) { ids.add(temp[1]!); withTemps.add(temp[1]!) }
    }
    // Directory enumeration finds a package published just before a crash. The
    // inverse check catches database-only backups, not just truncated packages.
    async function checkCopies() {
      const prefix = "cold.part:"
      let after: string | undefined
      for (;;) {
        const page = store.meta.list(prefix, 128, after)
        if (!page.length) return
        for (const { key, value } of page) {
          after = key
          if (key.startsWith("cold.part:image:")) {
            if (!store.hasBlob(key.slice("cold.part:image:".length))) throw new Error("[COLD]: missing image; restore the blobs directory from backup")
          } else if (key.startsWith("cold.part:claude:")) {
            const id = key.slice("cold.part:claude:".length)
            if (!/^[\w-]{1,160}$/.test(id)) throw new Error("[COLD]: invalid Claude package id")
            if ((await lstat(path.join(coldDir, `${id}.mzc`)).catch((error: NodeJS.ErrnoException) => {
              if (error.code !== "ENOENT") throw error
              return undefined
            }))?.isFile()) continue
            // A previous thaw may have installed the files before the database cleanup.
            const { logs, before } = JSON.parse(value) as { logs?: { project: string }[]; before: number }
            let restoredBytes = 0
            async function countFile(file: string, depth: number): Promise<void> {
              const info = await lstat(file)
              if (info.isDirectory() && depth < 128) {
                for (const child of await readdir(file)) await countFile(path.join(file, child), depth + 1)
              } else if (info.isFile() && info.nlink === 1) restoredBytes += info.size
              else throw new Error(`[COLD]: unsafe Claude copy ${id}`)
            }
            if (!projectsDir || !logs?.length) throw new Error("[COLD]: missing Claude package; check the original home and backup")
            for (const { project } of logs) {
              if (!project || project === "." || project === ".." || /[\\/:]/.test(project) || !(await lstat(path.join(projectsDir, project, `${id}.jsonl`)).catch(() => undefined))?.isFile()) {
                throw new Error(`[COLD]: missing Claude session ${id}; restore claude-cold from backup`)
              }
              await countFile(path.join(projectsDir, project, `${id}.jsonl`), 0)
            }
            for (const project of await readdir(projectsDir, { withFileTypes: true })) {
              if (!project.isDirectory()) continue
              const tree = path.join(projectsDir, project.name, id)
              const info = await lstat(tree).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error })
              if (info) await countFile(tree, 0)
            }
            if (!Number.isSafeInteger(before) || restoredBytes !== before) throw new Error(`[COLD]: incomplete or changed Claude session ${id}; check backup before downgrading`)
          }
        }
      }
    }
    await checkCopies()
    if (ids.size && !projectsDir) throw new Error("[COLD]: set CLAUDE_CONFIG_DIR to the original Claude home")
    const options = (externalId: string) => ({ projectsDir, coldDir, externalId, privacy: store.privacyFiles })
    let claudeBytes = 0
    for (const id of ids) claudeBytes += await claudeRestoreBytes(options(id))
    const blobs = path.join(dir, "blobs")
    async function* packed(pass: "check" | "restore" | "finish") {
      for (const shard of await readdir(blobs, { withFileTypes: true })) {
        if (!/^[a-f0-9]{2}$/.test(shard.name)) continue
        if (!shard.isDirectory()) throw new Error("[COLD]: unsafe blob shard")
        for (const file of await readdir(path.join(blobs, shard.name), { withFileTypes: true })) {
          if (file.name.endsWith(".mzi.info")) {
            const sha = file.name.slice(0, -9)
            if (!file.isFile() || !sha.startsWith(shard.name) || !store.hasBlob(sha)) throw new Error("[COLD]: image receipt without a readable file; check your backup")
            if (store.originalBlobBytes(sha) === undefined) throw new Error("[COLD]: invalid image receipt")
            if (pass === "check") {
              const plain = await lstat(path.join(blobs, shard.name, sha)).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error })
              if (plain && !plain.isFile()) throw new Error("[COLD]: unsafe restored image")
              if (plain) store.readBlob(sha)
            } else if (pass === "finish") {
              store.cold.restoredImage(sha, store.readBlob(sha).length)
            }
            continue
          }
          if (!file.name.endsWith(".mzi")) continue
          if (!file.isFile() || !file.name.startsWith(shard.name) || !/^[a-f0-9]{64}\.mzi$/.test(file.name)) throw new Error("[COLD]: invalid image package")
          yield file.name.slice(0, 64)
        }
      }
    }
    let imageBytes = 0
    for await (const sha of packed("check")) {
      const bytes = store.blobReadSize(sha, -1)
      if (bytes < 0) throw new Error("[COLD]: missing image receipt")
      imageBytes += bytes + 8192
    }
    const sizes = new Map<number, { free: number; needed: number }>()
    async function add(folder: string, bytes: number) {
      if (!bytes) return
      const { free, dev } = await volume(folder)
      sizes.set(dev, { free, needed: bytes + (sizes.get(dev)?.needed ?? 0) })
    }
    // The data folder may be the legacy alias, a link; what is inside it is still checked as it is.
    await add(await realpath(dir), 3 * await store.cold.textBytes() + (store.privacyFiles.enabled() ? database.size : 0) + 1)
    await add(blobs, imageBytes)
    await add(projectsDir, claudeBytes)
    for (const { free, needed } of sizes.values()) requireSpace(free, needed)
    store.settings.set({ coldAfterDays: null })
    let images = 0, claude = 0
    for await (const sha of packed("restore")) {
      store.blobPath(sha, true)
      store.readBlob(sha)
      images++
    }
    for (const id of ids) if (await restoreClaudeSession({ ...options(id), sweepTemps: withTemps.has(id) })) {
      store.cold.forget("claude", id)
      claude++
    }
    for await (const sha of packed("finish")) throw new Error(`[COLD]: image ${sha.slice(0, 12)} is still packed; retry before downgrading`)
    if (store.cold.hasClaudePackages()) throw new Error("[COLD]: Claude packages remain; retry before downgrading")
    const messages = await store.cold.thawAll()
    return { images, claude, messages }
  } finally { store.close() }
}
