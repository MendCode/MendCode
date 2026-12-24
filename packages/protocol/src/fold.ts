/** Lower case without accents (`presentacion` finds `presentación`), of the same length so positions agree with the text. */
export function foldText(text: string): string {
  let plain = true
  for (let at = 0; at < text.length; at++) if (text.charCodeAt(at) > 127) { plain = false; break }
  if (plain) return text.toLowerCase()
  let out = ""
  for (const char of text) {
    const bare = char.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase()
    out += bare.length === char.length ? bare : char
  }
  return out
}
