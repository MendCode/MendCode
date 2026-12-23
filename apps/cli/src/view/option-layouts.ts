export type OptionBindingKey = "q" | "l" | "r" | "p" | "," | "." | "}" | "b" | "s" | "m" | "t" | "g" | "v"
/** `macos`: read from the layout's own data with UCKeyTranslate (Option held, the key that types the letter on that layout). `unverified`: written from memory. */
export type OptionLayoutSource = "macos" | "unverified"
export type OptionLayout = { id: string; name: string; source: OptionLayoutSource; typed: Readonly<Partial<Record<OptionBindingKey, string>>> }

// Spanish - Legacy types `@` with Option+G, which people press for a mention: it stays a character there.
export const OPTION_LAYOUTS: readonly OptionLayout[] = [
  { id: "ABC", name: "ABC", source: "macos", typed: { q: "œ", l: "¬", r: "®", p: "π", ",": "≤", ".": "≥", "}": "’", b: "∫", s: "ß", m: "µ", t: "†", g: "©", v: "√" } },
  { id: "US", name: "U.S.", source: "macos", typed: { q: "œ", l: "¬", r: "®", p: "π", ",": "≤", ".": "≥", "}": "’", b: "∫", s: "ß", m: "µ", t: "†", g: "©", v: "√" } },
  { id: "USInternational-PC", name: "U.S. International - PC", source: "macos", typed: { q: "œ", l: "¬", r: "®", p: "π", ",": "≤", ".": "≥", "}": "’", b: "∫", s: "ß", m: "µ", t: "†", g: "©", v: "√" } },
  { id: "USExtended", name: "ABC - Extended", source: "macos", typed: { q: "œ", r: "®", ",": "≤", ".": "≥", "}": "’", s: "ß", t: "þ", g: "©" } },
  { id: "British", name: "British", source: "macos", typed: { q: "œ", l: "¬", r: "®", p: "π", ",": "≤", ".": "≥", "}": "’", b: "∫", s: "ß", m: "µ", t: "†", g: "©", v: "√" } },
  { id: "Australian", name: "Australian", source: "macos", typed: { q: "œ", l: "¬", r: "®", p: "π", ",": "≤", ".": "≥", "}": "’", b: "∫", s: "ß", m: "µ", t: "†", g: "©", v: "√" } },
  { id: "Dutch", name: "Dutch", source: "macos", typed: { q: "œ", l: "¬", r: "®", p: "π", ",": "≤", ".": "≥", "}": "’", b: "∫", s: "ß", m: "µ", t: "†", g: "©", v: "√" } },
  { id: "Spanish-ISO", name: "Spanish", source: "macos", typed: { q: "œ", r: "®", p: "π", b: "ß", s: "∫", m: "µ", t: "†", g: "\uf8ff", v: "√" } },
  { id: "Spanish", name: "Spanish - Legacy", source: "macos", typed: { q: "œ", l: "¬", r: "®", p: "π", ",": "Ÿ", b: "∫", s: "ß", m: "µ", t: "†", v: "√" } },
  { id: "LatinAmerican", name: "Latin American", source: "macos", typed: { l: "λ", r: "®", p: "π", b: "∫", s: "ß", m: "µ", t: "†", g: "©", v: "√" } },
  { id: "German", name: "German", source: "macos", typed: { r: "®", p: "π", ",": "∞", b: "∫", m: "µ", t: "†", g: "©", v: "√" } },
  { id: "French", name: "French", source: "macos", typed: { l: "¬", r: "®", p: "π", ",": "∞", b: "ß", s: "Ò", m: "µ", t: "†", g: "ﬁ", v: "◊" } },
  { id: "French-PC", name: "French - PC", source: "macos", typed: { l: "¬", r: "®", p: "π", ",": "∞", b: "ß", s: "Ò", m: "µ", t: "†", g: "ﬁ", v: "◊" } },
  { id: "Portuguese", name: "Portuguese", source: "macos", typed: { q: "œ", r: "®", p: "π", b: "∫", s: "ß", m: "µ", t: "™", g: "˙", v: "√" } },
  { id: "Brazilian", name: "Brazilian - Legacy", source: "macos", typed: { q: "œ", l: "¬", r: "®", p: "π", ",": "≤", ".": "≥", "}": "’", b: "∫", s: "ß", m: "µ", t: "†", g: "©", v: "√" } },
  { id: "Brazilian-ABNT2", name: "Brazilian - ABNT2", source: "macos", typed: { l: "ł", r: "®", p: "þ", ",": "≤", ".": "≥", "}": "º", b: "∫", s: "ß", m: "µ", t: "ŧ", g: "∆", v: "ʋ" } },
]
