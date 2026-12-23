import { withoutUnfinished } from "@mendcode/protocol/unfinished"
import type { Glyphs, Line } from "../ui/theme"
import { asciiGlyphs, marksOf } from "./tool-frame"
import { textWidth, truncateEnd } from "./wrap"

/** The daemon's notice that carries another chat's message (packages/daemon/src/peers.ts `peerMessage`). */
const MESSAGE = /^\[message from session (\S+) (".*") (?:in this project|in another project \(|on another machine \()/

/** The chat a notice's message came from; undefined for any other notice. */
export function answeredChat(notice: string): { id: string; title: string } | undefined {
  const [, id, quoted] = MESSAGE.exec(notice) ?? []
  if (!id || !quoted) return undefined
  try {
    return { id, title: String(JSON.parse(quoted)) }
  } catch {
    return { id, title: quoted.slice(1, -1) }
  }
}

/** The text on one row without the marks of Markdown: headings, fences, code spans and bold. The same signs in the text itself stay. */
const oneLine = (text: string) => text
  // Indentation only: a class that also takes line ends would scan a run of blank lines again from each of them.
  .replace(/^[^\S\r\n\u2028\u2029]*(?:`{3,}.*|#{1,6}\s+)/gm, "")
  .replace(/`([^`\n]+)`|(?<![\w*])\*\*(?=\S)([^*\n]+?)(?<=\S)\*\*(?![\w*])/g, (_, code?: string, bold?: string) => code ?? bold ?? "")
  .replace(/\s+/g, " ").trim()

/** The row of an answer that went to another chat: who it went to and, while it is folded, how it starts. */
export function peerAnswerRow(input: { title: string; text: string; open: boolean; width: number; glyphs: Glyphs }): Line {
  const { width, glyphs: g } = input
  const lead = `${g.tool} `
  const head = truncateEnd(`Replied to ${input.title.replace(/\s+/g, " ").trim() || "another chat"}`, Math.max(8, width - textWidth(lead)))
  const room = width - textWidth(lead) - textWidth(head) - 3
  const start = input.open ? "" : oneLine(withoutUnfinished(input.text))
  return [
    { text: lead, fg: "muted" },
    { text: head, fg: "muted" },
    ...(start && room >= 8 ? [{ text: ` ${marksOf(asciiGlyphs()).dot} ${truncateEnd(start, room)}`, fg: "muted" as const, dim: true }] : []),
  ]
}
