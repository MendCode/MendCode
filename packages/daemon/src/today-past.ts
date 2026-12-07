import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"

/**
 * Today chats older than the days `today.json` remembers (`MAX_TODAY_SESSIONS`): they no longer act as Today, but lists keep them
 * under it. A file of its own, so an older build that reads `today.json` strictly never meets a key it does not know.
 */
export const TODAY_PAST_FILE = "today-past.json"
/** About ten years of days: the oldest leave first. */
export const MAX_TODAY_PAST = 4_000

export function readTodayPast(dir: string): string[] {
  try {
    const raw = JSON.parse(readFileSync(path.join(dir, TODAY_PAST_FILE), "utf8")) as unknown
    return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 200) : []
  } catch { return [] }
}

/** Adds chats to the past list (once each, oldest first) and returns the list written. */
export function addTodayPast(dir: string, sessionIds: readonly string[]): string[] {
  const next = [...new Set([...readTodayPast(dir), ...sessionIds])].slice(-MAX_TODAY_PAST)
  const target = path.join(dir, TODAY_PAST_FILE)
  mkdirSync(dir, { recursive: true })
  const temporary = `${target}.${process.pid}.tmp`
  writeFileSync(temporary, JSON.stringify(next) + "\n", { mode: 0o600 })
  renameSync(temporary, target)
  return next
}
