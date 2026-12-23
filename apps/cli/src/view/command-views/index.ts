import type { Span } from "../../ui/theme"
import { gitView } from "../git-output"
import { failuresReader } from "./failures"
import { ghReader } from "./gh"
import { installReader } from "./install"
import { MAX_READ_LINES, type CommandReader, type CommandView } from "./types"

const gitReader: CommandReader = { id: "git", read: gitView }

/** The commands the full view draws its own card for. A new one is a file here and its name in this list. */
const READERS: readonly CommandReader[] = [gitReader, ghReader, failuresReader, installReader]

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\r/g
/** A tab has no width of its own on screen. */
const untabbed = (row: Span[]) => row.filter((part) => part.text).map((part) => (part.text.includes("\t") ? { ...part, text: part.text.replaceAll("\t", "  ") } : part))

/** The output is read as it came, tabs and all: a program's columns are told apart by them. */
export function commandView({ command, text, failed }: { command: string; text: string; failed: boolean }): CommandView | undefined {
  const lines = text.replace(ANSI, "").trimEnd().split("\n")
  if (lines.length > MAX_READ_LINES) return undefined
  for (const reader of READERS) {
    const view = failed && !reader.failures ? undefined : reader.read(command, lines)
    if (view) return { facts: untabbed(view.facts), rows: view.rows.map(untabbed) }
  }
  return undefined
}
