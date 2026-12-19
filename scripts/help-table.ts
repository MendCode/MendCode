import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import type { HelpTable } from "../apps/cli/src/fast-help"

/** The build hands the captured table to the bundle through this file path (apps/cli/src/fast-help-table.ts reads it). */
export const HELP_TABLE_ENV = "MENDCODE_HELP_TABLE"

/** Words that are not in the help index but answer `--help` with their own page. */
const EXTRA_WORDS = ["upgrade", "update", "migrate-v1", "dev", "serve", "service"]

/** Every word whose help the binary answers without loading the program: the index, its aliases and every registered command. */
export async function helpWords(root: string): Promise<string[]> {
  const { HELP_ALIASES, HELP_GROUPS } = await import(path.join(root, "apps/cli/src/help-index.ts"))
  const { NAMES, USAGE } = await import(path.join(root, "apps/cli/src/automation.ts"))
  const { COMMANDS } = await import(path.join(root, "apps/cli/src/support-output.ts"))
  const listed = (HELP_GROUPS as readonly { entries: readonly { command: string }[] }[]).flatMap((group) => group.entries.map((entry) => entry.command))
  return [...new Set<string>([...listed, ...Object.keys(HELP_ALIASES), ...Object.keys(USAGE), ...NAMES, ...COMMANDS, ...EXTRA_WORDS])].sort()
}

/** The argument lists a help or version answer is captured for; `-h`/`-v` are spelled `--help`/`--version` before any command sees them. */
export const helpForms = (words: readonly string[]): string[][] => [["--help"], ["help"], ["--version"], ...words.flatMap((word) => [[word, "--help"], ["help", word]])]

/**
 * Runs the program from source once per form, with an empty home and data directory, and keeps every answer that printed to stdout
 * alone and exited 0. What the binary prints for those arguments is then exactly what the full program printed at build time; any
 * other argument list (or one whose answer needed stderr or a non-zero exit) still runs the full program.
 */
export async function captureHelpTable({ root, bun = process.execPath, words, jobs = 6 }: { root: string; bun?: string; words?: readonly string[]; jobs?: number }): Promise<HelpTable> {
  const forms = helpForms(words ?? await helpWords(root))
  const scratch = mkdtempSync(path.join(tmpdir(), "mendcode-help-"))
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(process.env)) if (value !== undefined && !/^(MENDCODE_|CLAUDE|ANTHROPIC_|TUIOS_|GIT_)/.test(name)) env[name] = value
  Object.assign(env, { HOME: scratch, USERPROFILE: scratch, MENDCODE_DIR: path.join(scratch, "data"), NO_COLOR: "1" })
  const answers = new Map<string, string>()
  try {
    let next = 0
    await Promise.all(Array.from({ length: Math.max(1, jobs) }, async () => {
      while (next < forms.length) {
        const form = forms[next++]!
        const child = Bun.spawn([bun, path.join(root, "apps/cli/src/main.ts"), ...form], { cwd: scratch, env, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 20_000 })
        const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
        if (code === 0 && out && !err) answers.set(form.join(" "), out)
      }
    }))
  } finally { rmSync(scratch, { recursive: true, force: true }) }
  const texts: string[] = []
  const table: HelpTable = { texts, answers: {} }
  for (const key of [...answers.keys()].sort()) {
    const text = answers.get(key)!
    let index = texts.indexOf(text)
    if (index < 0) index = texts.push(text) - 1
    table.answers[key] = index
  }
  return table
}
