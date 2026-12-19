import type { Line, Span } from "../ui/theme"

/**
 * Opt-in colours for the option block of an approval or a question (`optionColors` of `api.view`, docs/views.md). The block is the
 * terminal's: its rows, keys and click regions never change. A view may only say "where you use role A, use role B (or #hex)", which
 * is applied to the block's spans. A span whose new foreground would equal its background keeps its own colours, so a mapping cannot
 * hide an option.
 */

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i

export type OptionColors = Readonly<Record<string, string>>

/** The mapping's valid entries (a role name to a role name or a hex colour), at most 16; anything else is left out. */
export function cleanOptionColors(raw: unknown, isRole: (name: string) => boolean): OptionColors | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  for (const [from, to] of Object.entries(raw).slice(0, 16)) if (isRole(from) && typeof to === "string" && (isRole(to) || HEX.test(to))) out[from] = to
  return Object.keys(out).length ? out : undefined
}

const same = (a: { role?: string | undefined; hex?: string | undefined }, b: { role?: string | undefined; hex?: string | undefined }) =>
  (a.hex !== undefined && a.hex === b.hex) || (a.hex === undefined && b.hex === undefined && a.role !== undefined && a.role === b.role)

function recolorSpan(span: Span, map: OptionColors): Span {
  const fgTo = span.fg !== undefined && span.fgHex === undefined ? map[span.fg] : undefined
  const bgTo = span.bg !== undefined && span.bgHex === undefined ? map[span.bg] : undefined
  if (fgTo === undefined && bgTo === undefined) return span
  const next: Span = { ...span }
  if (fgTo !== undefined) {
    delete next.fg
    if (HEX.test(fgTo)) next.fgHex = fgTo
    else next.fg = fgTo as NonNullable<Span["fg"]>
  }
  if (bgTo !== undefined) {
    delete next.bg
    if (HEX.test(bgTo)) next.bgHex = bgTo
    else next.bg = bgTo as NonNullable<Span["bg"]>
  }
  const hasBg = next.bg !== undefined || next.bgHex !== undefined
  const hasFg = next.fg !== undefined || next.fgHex !== undefined
  return hasBg && hasFg && same({ role: next.fg, hex: next.fgHex }, { role: next.bg, hex: next.bgHex }) ? span : next
}

/** The block's rows with the mapping applied; the rows come back as they are when the mapping is empty. */
export function recolorOptions(rows: Line[], map: OptionColors | undefined): Line[] {
  if (!map) return rows
  return rows.map((row) => row.map((span) => recolorSpan(span, map)))
}
