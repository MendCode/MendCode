/**
 * How well what was typed matches a row of a search, the one order of the store and the terminal: the store picks which chats are worth
 * bringing, the terminal draws them, and a rule of its own in either would leave out the row the other puts first.
 */
export const TIER_PREFIX = 5
const TIER_WORD = 4
const TIER_INSIDE = 3
export const TIER_WORDS = 2
const TIER_SCATTERED = 1
const SUB = 65535
export const packed = (tier: number, sub: number) => (tier << 16) | Math.max(0, Math.min(SUB, sub))

const isLowerCode = (code: number) => code >= 97 && code <= 122
const isUpperCode = (code: number) => code >= 65 && code <= 90
const isWordCode = (code: number) => isLowerCode(code) || isUpperCode(code) || (code >= 48 && code <= 57) || code > 127
/** A word starts at the first char, after a char that is no letter or digit, and at a camelCase hump. */
export function wordStart(raw: string, at: number): boolean {
  if (at === 0) return true
  const before = raw.charCodeAt(at - 1)
  return !isWordCode(before) || (isUpperCode(raw.charCodeAt(at)) && isLowerCode(before))
}

const baseName = (directory: string) => directory.replace(/\/+$/, "").split("/").pop() || directory
/** A folder name with its separators as spaces, so `orbit ops` finds `orbit-ops`. */
export const spaced = (name: string) => name.replace(/[-_.]+/g, " ").trim()
/** What a chat is found by besides its title: its folder's own name, as it is and with spaces. */
export const folderWords = (directory: string) => `${baseName(directory)} ${spaced(baseName(directory))}`

/**
 * How well `query` matches `hay` as one run, both folded (`raw` is the text itself); 0 for no match. Higher tiers win: a prefix (shorter
 * texts first), a run at a word start, a run inside a word (earlier first).
 */
function runScore(hay: string, raw: string, query: string): number {
  if (query.length > hay.length) return 0
  let at = hay.indexOf(query)
  if (at < 0) return 0
  if (at === 0) return packed(TIER_PREFIX, SUB - hay.length)
  const first = at
  while (at > 0) {
    if (wordStart(raw, at)) return packed(TIER_WORD, SUB - at)
    at = hay.indexOf(query, at + 1)
  }
  return packed(TIER_INSIDE, SUB - first)
}

/**
 * A row's score: its label first; its path also matches as a run, one step below the label's own tier. Several words that each stand in
 * the label or the path, in any order, come after every run. 0 when it does not hold them. `words`: empty for a single one.
 */
export function matchScore(lower: string, raw: string, pathLower: string, pathRaw: string, query: string, words: readonly string[]): number {
  const own = runScore(lower, raw, query)
  const ownTier = own >>> 16
  let best = own ? packed(ownTier * 2 + 1, own & SUB) : 0
  if (pathLower && ownTier < TIER_PREFIX) {
    const other = runScore(pathLower, pathRaw, query)
    if (other) best = Math.max(best, packed((other >>> 16) * 2, other & SUB))
  }
  if (best || !words.length) return best
  let inLabel = 0
  for (const word of words) {
    if (lower.includes(word)) inLabel++
    else if (!pathLower.includes(word)) return 0
  }
  return packed(TIER_WORDS * 2, inLabel)
}

/** The letters of `query` in order, with the fewest gaps and the most word starts first; its spaces are skipped. 0 when `hay` lacks one. */
export function scatteredScore(hay: string, raw: string, query: string): number {
  let from = 0
  let begin = -1
  let end = 0
  let starts = 0
  for (let index = 0; index < query.length; index++) {
    const code = query.charCodeAt(index)
    if (code === 32) continue
    while (from < hay.length && hay.charCodeAt(from) !== code) from++
    if (from === hay.length) return 0
    if (begin < 0) begin = from
    if (wordStart(raw, from)) starts++
    end = from++
  }
  return begin < 0 ? 0 : packed(TIER_SCATTERED * 2 + 1, 32768 + starts * 512 - (end - begin) * 8 - begin)
}
