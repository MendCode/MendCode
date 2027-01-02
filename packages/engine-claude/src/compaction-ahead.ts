import { createHash } from "node:crypto"
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import type { ClaudeAheadPolicy } from "@mendcode/protocol/wire"
import registerFile from "../assets/compaction-ahead/register.mjs" with { type: "file" }

/**
 * Compaction ahead for Claude Code (docs/compaction.md, "Compaction ahead"). Claude Code writes its own summary in the background
 * only in its interactive terminal; in `claude -p`, as MendCode runs it, every automatic compaction stops the turn while the summary
 * is written. A hooks module (Claude Code's documented mods, which run in `claude -p`) writes it ahead with `$.model.fork` and answers
 * the compaction with it (`assets/compaction-ahead/register.mjs`). This file puts the module on disk and says how a process gets it.
 */

export const CLAUDE_AHEAD_PLUGIN = "mendcode-compaction-ahead"
const PLUGIN_PREFIX = "plugin-"

const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16)

async function writeAtomic(file: string, text: string) {
  const partial = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  await writeFile(partial, text, { mode: 0o600 })
  await rename(partial, file)
}

/**
 * The plugin folder for this build's hooks module, under `dir`: written once per module content, atomically, and older builds'
 * folders removed. Resolves to the folder `--plugin-dir` takes.
 */
export async function ensureAheadPlugin(dir: string): Promise<string> {
  const source = await Bun.file(registerFile).text()
  const folder = path.join(dir, `${PLUGIN_PREFIX}${digest(source)}`)
  const register = path.join(folder, "hooks", "register.js")
  if (await Bun.file(register).exists()) return folder
  await mkdir(path.join(folder, ".claude-plugin"), { recursive: true, mode: 0o700 })
  await mkdir(path.join(folder, "hooks"), { recursive: true, mode: 0o700 })
  await writeAtomic(path.join(folder, ".claude-plugin", "plugin.json"), `${JSON.stringify({ name: CLAUDE_AHEAD_PLUGIN, version: "1.0.0", description: "MendCode: writes the compaction summary ahead, so a compaction does not stop the turn" }, null, 2)}\n`)
  await writeAtomic(path.join(folder, "hooks", "hooks.json"), `${JSON.stringify({ description: "MendCode compaction ahead", modules: ["./register.js"] }, null, 2)}\n`)
  // The module last: its presence says the folder is whole.
  await writeAtomic(register, source)
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (name.startsWith(PLUGIN_PREFIX) && path.join(dir, name) !== folder) await rm(path.join(dir, name), { recursive: true, force: true }).catch(() => undefined)
  }
  return folder
}

/** The compaction prompt in a file of its own (one per prompt text), for the module to read when it starts a summary. */
export async function aheadPromptFile(dir: string, prompt: string): Promise<string> {
  const file = path.join(dir, "prompts", `${digest(prompt)}.md`)
  if (await Bun.file(file).exists()) return file
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  await writeAtomic(file, prompt)
  return file
}

/**
 * The file a session's ready summary waits in between its `claude` processes (a bridged turn ends its own), under `dir`. The hooks
 * module writes it and empties it once a compaction used it; the daemon removes it with the session.
 */
export async function aheadReadyFile(dir: string, sessionId: string): Promise<string> {
  const folder = path.join(dir, "ready")
  await mkdir(folder, { recursive: true, mode: 0o700 })
  return path.join(folder, `${sessionId}.json`)
}

/** What a `claude` process is started with to compact ahead: the plugin folder and the module's settings. */
export function aheadProcess(input: { plugin: string; promptFile: string; policy: ClaudeAheadPolicy; languageFile?: string | undefined; readyFile?: string | undefined }): { args: string[]; env: Record<string, string> } {
  return {
    args: ["--plugin-dir", input.plugin],
    env: {
      MENDCODE_AHEAD_AT: String(input.policy.startAt),
      MENDCODE_AHEAD_POINT: String(input.policy.point),
      MENDCODE_AHEAD_MAX_TURNS: String(input.policy.maxTurns),
      MENDCODE_AHEAD_PROMPT_FILE: input.promptFile,
      ...(input.languageFile ? { MENDCODE_AHEAD_LANGUAGE_FILE: input.languageFile } : {}),
      ...(input.readyFile ? { MENDCODE_AHEAD_READY_FILE: input.readyFile } : {}),
    },
  }
}
