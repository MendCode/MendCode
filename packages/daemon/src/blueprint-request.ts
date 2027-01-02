/**
 * Whether a message asks to think an idea through (docs/blueprints.md): what opens a Blueprint draft in that chat. Decided by the
 * words alone, so no other chat pays a token or a model call for it. Only a direct request at the start of the message counts: not a
 * mention ("what did we think of that idea?"), nor a request to do something ("I have an idea: add a button").
 */
const LEAD = /^(?:(?:hey|hi|ok|okay|so|now|well|please|hola|oye|bueno|dale|ahora|mira|por favor|pues)[\s,!.:]+)*/i
const SPANISH = [
  /^(?:(?:yo\s+)?(?:quiero|quisiera|necesito|me gustar[ií]a)|vamos a|podemos|puedes ayudarme a|ay[uú]dame a|quiero que me ayudes a)\s+(?:pensar|repensar|aterrizar|madurar|explorar|desarrollar|darle vueltas a)\s+(?:juntos\s+|contigo\s+|bien\s+|en\s+|sobre\s+)*(?:una|la|mi|esta|otra)\s+(?:nueva\s+)?idea\b/,
  /^(?:pensemos|exploremos|aterricemos|desarrollemos)\s+(?:juntos\s+|bien\s+|en\s+)*(?:una|la|mi|esta|otra)\s+(?:nueva\s+)?idea\b/,
  /^tengo una (?:nueva )?idea\b[^.!?\n]{0,80}\b(?:quiero|quisiera|vamos a|ay[uú]dame a)\s+(?:pensarla|aterrizarla|madurarla|explorarla|desarrollarla)\b/,
  /^tengo una (?:nueva )?idea[\s.!…]*$/,
]
const ENGLISH = [
  /^(?:i\s+(?:want|need|would like)\s+to|i['’]d like to|let['’]?s|let us|help me(?: to)?|(?:can|could) (?:we|you help me(?: to)?)|we should)\s+(?:think|talk|work|brainstorm|explore|shape|flesh)\s+(?:(?:through|about|out|on|over|up)\s+)?(?:an|the|my|this|another|a new)\s+idea\b/,
  /^i have an? (?:new )?idea\b[^.!?\n]{0,80}\b(?:want to|let['’]?s|help me)\s+(?:think|talk|work|flesh)\s+(?:it|this)\s+(?:through|out|over)\b/,
  /^i have an? (?:new )?idea[\s.!…]*$/,
]

export function blueprintRequest(text: string): boolean {
  const start = text.slice(0, 300).replace(/^[\s¿¡]+/u, "").replace(LEAD, "").replace(/^[¿¡]+/u, "").toLowerCase()
  // The two last patterns take the whole message: a long one was cut here and is not only that sentence.
  const whole = text.length <= 300 ? start.trimEnd() : `${start} …more`
  return [...SPANISH, ...ENGLISH].some((pattern) => pattern.test(whole))
}

/** What a chat's open draft remembers: the mode to go back to, and its document once it has one. `closing`: closed while an answer ran. */
export type OpenDraft = { previous: string; path?: string; resumed?: true; closing?: true }

export function readOpenDraft(raw: string | undefined | null): OpenDraft | undefined {
  if (!raw) return undefined
  try {
    const value = JSON.parse(raw) as Partial<OpenDraft>
    return typeof value.previous === "string" ? { previous: value.previous, ...(typeof value.path === "string" ? { path: value.path } : {}), ...(value.resumed === true ? { resumed: true as const } : {}), ...(value.closing === true ? { closing: true as const } : {}) } : undefined
  } catch { return undefined }
}

export const blueprintKey = (sessionId: string) => `blueprint.draft:${sessionId}`
