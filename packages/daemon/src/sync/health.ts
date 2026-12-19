import { statfsSync } from "node:fs"
import { tmpdir } from "node:os"

/** A disk is low under this many free bytes or this share of its size: little enough that a write fails soon. */
export const LOW_DISK_BYTES = 20 * 1024 * 1024
export const LOW_DISK_SHARE = 0.05
/** The hub looks at its disks at most this often: one `statfs` per folder, no timer. */
const LOOK_EVERY_MS = 30_000

type Free = { freeBytes: number; totalBytes: number }

/** The words for a disk that is nearly full, or undefined while it has room. `name` is how the folder is called to the person. */
export function lowDiskNote(name: string, { freeBytes, totalBytes }: Free): string | undefined {
  if (totalBytes <= 0) return undefined
  if (freeBytes >= LOW_DISK_BYTES && freeBytes / totalBytes >= LOW_DISK_SHARE) return undefined
  return `${name} full (${Math.max(0, Math.round(freeBytes / (1024 * 1024)))} MB free of ${Math.round(totalBytes / (1024 * 1024))} MB)`
}

const defaultFree = (folder: string): Free | undefined => {
  try {
    const info = statfsSync(folder)
    return { freeBytes: Number(info.bavail) * Number(info.bsize), totalBytes: Number(info.blocks) * Number(info.bsize) }
  } catch { return undefined }
}

/**
 * What a hub says about its own disks: the data folder and the temp folder (a container's `/tmp` can be a small memory disk that
 * stops every write, and the link with it). One line, empty while both have room; looked at when asked, at most every 30 s.
 */
export function createHubHealth({ dataDir, now, free = defaultFree, temp = tmpdir() }: { dataDir: string; now(): number; free?: (folder: string) => Free | undefined; temp?: string }) {
  let at = -Infinity
  let text = ""
  return {
    note(): string {
      if (now() - at < LOOK_EVERY_MS) return text
      at = now()
      const notes: string[] = []
      for (const [name, folder] of [[temp, temp], ["data dir", dataDir]] as const) {
        const found = free(folder)
        const note = found ? lowDiskNote(name, found) : undefined
        if (note) notes.push(note)
      }
      return text = notes.join("; ")
    },
  }
}
