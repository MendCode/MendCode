const plain = (text: string) => {
  for (let at = 0; at < text.length; at++) if (text.charCodeAt(at) > 127) return false
  return true
}

/** A text without accents, however they are written (`ó` can be two characters). The marks other scripts write their vowels with stay: they make another word. */
export const bareText = (text: string): string => plain(text) ? text : text.normalize("NFD").replace(/[\u0300-\u036f]+/g, "").normalize("NFC")

/**
 * Lower case without accents: `presentacion` finds `presentación`. The one rule of every search, in the store and in the terminal. Greek
 * has a second small sigma for the end of a word: the start of a word must match before it is whole.
 */
export const foldText = (text: string): string => plain(text) ? text.toLowerCase() : bareText(text).toLowerCase().replaceAll("ς", "σ")
