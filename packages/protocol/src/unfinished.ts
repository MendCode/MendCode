/** The line an agent ends an answer to another chat with when its work goes on. Chats read it; people never see it. */
export const UNFINISHED = "[not finished]"

const bare = (line: string) => line.trim().replace(/[*_`\s]+$/, "").replace(/^[*_`\s]+/, "").toLowerCase()

/** Whether an answer ends with that line, alone on it. */
export function endsUnfinished(text: string): boolean {
  const end = text.trimEnd()
  return bare(end.slice(end.lastIndexOf("\n") + 1)) === UNFINISHED
}

/**
 * Whether an answer to a peer message leaves the work open: it says so, or it opens or closes with a question, which is what a model
 * that forgot the line does while it waits for its user.
 */
export function leavesOpen(answer: string): "said" | "asked" | undefined {
  const text = answer.trim()
  if (endsUnfinished(text)) return "said"
  return asks(text) ? "asked" : undefined
}

/** Whether an answer opens or closes with a question, not counting the `UNFINISHED` line. */
export function asks(answer: string): boolean {
  const paragraphs = withoutUnfinished(answer).trim().split(/\n\s*\n/)
  return [paragraphs[0]!, paragraphs.at(-1)!].some((paragraph) => /\?(?=[\s*_`"»)]|$)/.test(paragraph))
}

/** The answer without that line. `writing`: the text is still arriving, so a last line that may become the mark waits too. */
export function withoutUnfinished(text: string, writing = false): string {
  const end = text.trimEnd()
  const at = end.lastIndexOf("\n") + 1
  const last = bare(end.slice(at))
  return last === UNFINISHED || writing && last !== "" && UNFINISHED.startsWith(last) ? end.slice(0, at).trimEnd() : text
}
