import { isAbsolute } from "node:path"

/** `/graph scope` entries as walk paths: relative, `/`-separated, inside the folder, without `..`; anything else is dropped. No other imports: the terminal loads it for the command. */
export function cleanScope(scope: readonly string[] | undefined): string[] {
  const clean = new Set<string>()
  for (const raw of scope ?? []) {
    const slashed = raw.replace(/\\/g, "/")
    const entry = slashed.replace(/\/+$/, "").split("/").filter((part) => part !== ".").join("/")
    if (!entry || isAbsolute(slashed) || entry.split("/").some((part) => part === ".." || part === "")) continue
    clean.add(entry)
  }
  return [...clean].sort()
}

/** Whether a relative path lies in the scope, or (for a directory) leads to it. An empty scope holds everything. */
export function inScope(scope: readonly string[], rel: string, isDir: boolean): boolean {
  if (!scope.length) return true
  return scope.some((entry) => rel === entry || rel.startsWith(`${entry}/`) || (isDir && entry.startsWith(`${rel}/`)))
}
