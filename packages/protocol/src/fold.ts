const plain = (text: string) => {
  for (let at = 0; at < text.length; at++) if (text.charCodeAt(at) > 127) return false
  return true
}
const bare = (text: string) => text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase()

/** Lower case without accents, however they are written: `presentacion` finds `presentación`, and so does an `ó` made of two characters. */
export const foldText = (text: string): string => plain(text) ? text.toLowerCase() : bare(text)

/** The same for a text in NFC, of the same length, so positions agree with the text. */
export function foldAligned(text: string): string {
  if (plain(text)) return text.toLowerCase()
  let out = ""
  for (const char of text) {
    const folded = bare(char)
    out += folded.length === char.length ? folded : char
  }
  return out
}
