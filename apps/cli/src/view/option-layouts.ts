export type OptionBindingKey = "q" | "l" | "r" | "p" | "," | "." | "}" | "b" | "s" | "m" | "t" | "h"
/** `macos`: read from the layout's own data with UCKeyTranslate (Option held, the key that types the letter on that layout). `unverified`: written from memory. */
export type OptionLayoutSource = "macos" | "unverified"
export type OptionLayout = { id: string; name: string; source: OptionLayoutSource; typed: Readonly<Partial<Record<OptionBindingKey, string>>> }

export const OPTION_LAYOUTS: readonly OptionLayout[] = [
  { id: "ABC", name: "ABC", source: "macos", typed: { q: "œ", l: "¬", r: "®", p: "π", ",": "≤", ".": "≥", "}": "’", b: "∫", s: "ß", m: "µ", t: "†", h: "˙" } },
  { id: "US", name: "U.S.", source: "macos", typed: { q: "œ", l: "¬", r: "®", p: "π", ",": "≤", ".": "≥", "}": "’", b: "∫", s: "ß", m: "µ", t: "†", h: "˙" } },
  { id: "USInternational-PC", name: "U.S. International - PC", source: "macos", typed: { q: "œ", l: "¬", r: "®", p: "π", ",": "≤", ".": "≥", "}": "’", b: "∫", s: "ß", m: "µ", t: "†", h: "˙" } },
  { id: "USExtended", name: "ABC - Extended", source: "macos", typed: { q: "œ", r: "®", ",": "≤", ".": "≥", "}": "’", s: "ß", t: "þ" } },
  { id: "British", name: "British", source: "macos", typed: { q: "œ", l: "¬", r: "®", p: "π", ",": "≤", ".": "≥", "}": "’", b: "∫", s: "ß", m: "µ", t: "†", h: "˙" } },
  { id: "Australian", name: "Australian", source: "macos", typed: { q: "œ", l: "¬", r: "®", p: "π", ",": "≤", ".": "≥", "}": "’", b: "∫", s: "ß", m: "µ", t: "†", h: "˙" } },
  { id: "Dutch", name: "Dutch", source: "macos", typed: { q: "œ", l: "¬", r: "®", p: "π", ",": "≤", ".": "≥", "}": "’", b: "∫", s: "ß", m: "µ", t: "†", h: "˙" } },
  { id: "Spanish-ISO", name: "Spanish", source: "macos", typed: { q: "œ", r: "®", p: "π", b: "ß", s: "∫", m: "µ", t: "†", h: "™" } },
  { id: "Spanish", name: "Spanish - Legacy", source: "macos", typed: { q: "œ", l: "¬", r: "®", p: "π", ",": "Ÿ", b: "∫", s: "ß", m: "µ", t: "†", h: "™" } },
  { id: "LatinAmerican", name: "Latin American", source: "macos", typed: { l: "λ", r: "®", p: "π", b: "∫", s: "ß", m: "µ", t: "†" } },
  { id: "German", name: "German", source: "macos", typed: { r: "®", p: "π", ",": "∞", b: "∫", m: "µ", t: "†", h: "ª" } },
  { id: "French", name: "French", source: "macos", typed: { l: "¬", r: "®", p: "π", ",": "∞", b: "ß", s: "Ò", m: "µ", t: "†", h: "Ì" } },
  { id: "French-PC", name: "French - PC", source: "macos", typed: { l: "¬", r: "®", p: "π", ",": "∞", b: "ß", s: "Ò", m: "µ", t: "†", h: "Ì" } },
  { id: "Portuguese", name: "Portuguese", source: "macos", typed: { q: "œ", r: "®", p: "π", b: "∫", s: "ß", m: "µ", t: "™", h: "ˇ" } },
  { id: "Brazilian", name: "Brazilian - Legacy", source: "macos", typed: { q: "œ", l: "¬", r: "®", p: "π", ",": "≤", ".": "≥", "}": "’", b: "∫", s: "ß", m: "µ", t: "†", h: "˙" } },
  { id: "Brazilian-ABNT2", name: "Brazilian - ABNT2", source: "macos", typed: { l: "ł", r: "®", p: "þ", ",": "≤", ".": "≥", "}": "º", b: "∫", s: "ß", m: "µ", t: "ŧ", h: "ħ" } },
]
