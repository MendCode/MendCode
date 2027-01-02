import type { Span } from "./attachments"

/** A large paste kept out of the prompt: the prompt holds `label`, the message gets `text` in its place. */
export type PendingPaste = { label: string; text: string }

/**
 * The label for a paste of `chars` characters, as Codex names it: `[Pasted Content 4210 chars]`, then `[Pasted Content 4210 chars #2]`…
 * while an earlier paste of the same size still has its label in the prompt. Never one already written in `text`.
 */
export function pasteLabel(chars: number, pending: readonly PendingPaste[], text = ""): string {
  const base = `[Pasted Content ${chars} chars`
  let highest = 0
  for (const paste of pending) {
    if (paste.label === `${base}]`) highest = Math.max(highest, 1)
    const suffix = paste.label.startsWith(`${base} #`) ? Number(paste.label.slice(base.length + 2, -1)) : NaN
    if (Number.isInteger(suffix)) highest = Math.max(highest, suffix)
  }
  let label = highest ? `${base} #${highest + 1}]` : `${base}]`
  while (text.includes(label)) label = `${base} #${++highest + 1}]`
  return label
}

/** The pastes whose label is still in `text`: a label the user deleted or edited took its paste with it. */
export function livePastes(pending: readonly PendingPaste[], text: string): PendingPaste[] {
  return pending.filter((paste) => text.includes(paste.label))
}

/** `text` with each paste's label replaced by the pasted text, and where each one stands in it, in order. The label is its first occurrence in `text` itself: one written inside a paste is only words. */
export function layoutPastes(text: string, pending: readonly PendingPaste[]): { text: string; spans: Span[] } {
  const spans: Span[] = []
  let out = ""
  let at = 0
  for (const { paste, from } of pending.map((paste) => ({ paste, from: text.indexOf(paste.label) })).sort((a, b) => a.from - b.from)) {
    if (from < at) continue
    out += text.slice(at, from)
    spans.push({ from: out.length, to: out.length + paste.text.length })
    out += paste.text
    at = from + paste.label.length
  }
  return { text: out + text.slice(at), spans }
}

export const expandPastes = (text: string, pending: readonly PendingPaste[]): string => layoutPastes(text, pending).text

/** The inverse: an expanded text with the stretches that were pasted as labels again. */
export function chipPastes(text: string, spans: readonly Span[]): { text: string; pastes: PendingPaste[] } {
  const pastes: PendingPaste[] = []
  let out = ""
  let at = 0
  for (const { from, to } of spans) {
    const label = pasteLabel(to - from, pastes, text)
    pastes.push({ label, text: text.slice(from, to) })
    out += text.slice(at, from) + label
    at = to
  }
  return { text: out + text.slice(at), pastes }
}
