/** Only the current, original user message can authorize one fact. Expanded context is never consent. */
export function explicitMemoryConsent(prompt: string, fact: string) {
  if (/\b(?:translate|traduce|example|ejemplo)\b|```/i.test(prompt)) return false
  if (/\b(?:do not|don't|never|no)\s+(?:remember|recuerda|recuerdes|guardar)\b/i.test(prompt)) return false
  if (!/\b(?:remember|recuerda|recuerde|acuérdate)\b/i.test(prompt)) return false
  const normalize = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()
  const source = normalize(prompt)
  const text = normalize(fact)
  if (["not", "no", "never", "nunca", "don t"].some((word) => source.includes(`${word} ${text}`))) return false
  if (source.includes(text)) return true
  // A narrow bilingual identity form; other paraphrases continue to ask.
  const name = /^(?:the user s name is|the user is named|el usuario se llama|mi nombre es|me llamo) (.+)$/.exec(text)?.[1]
  return !!name && (source.includes(`me llamo ${name}`) || source.includes(`my name is ${name}`) || source.includes(`mi nombre es ${name}`))
}

/** Words that make a request a standing instruction or an explicit save, in English and Spanish. */
const DURABLE_MARKER = /\b(?:always|never|from now on|going forward|remember|i prefer|i like|by default|siempre|nunca|de ahora en adelante|a partir de ahora|recuerda|recuerde|prefiero|por defecto)\b/i
/** More ways to say a rule holds beyond this chat. Apart from the markers above, which also decide whether a save only restates its request. */
const LASTING = /(?<!\p{L})(?:every time|each time|in general|(?:all|every) (?:my )?(?:projects?|chats?|sessions?)|memori[sz]e|i (?:don't|do not) (?:like|want you to)|i hate|cada vez|en adelante|jam[aá]s|en general|todos (?:mis|los) (?:proyectos|chats)|acu[eé]rdate|no (?:te )?olvides|memoriza|(?:gu[aá]rda(?:lo|la)?|save|add|keep)\P{L}.{0,40}(?:memoria|memory)|no me gusta|me gusta|odio)(?!\p{L})/iu
/** Words that say it is only for now; they win over the ones that say it lasts. */
const FOR_NOW = /(?<!\p{L})(?:for now|for the moment|this time|just today|only today|temporar(?:y|ily)|por ahora|por el momento|de momento|por hoy|solo hoy|s[oó]lo hoy|esta vez|temporal(?:mente)?|mientras tanto)(?!\p{L})/iu

/**
 * Whether the user said, in what they last wrote, something meant to hold beyond the chat. A memory for every project needs it:
 * "use the other model, to save quota" is a choice for the work at hand, however much the agent reads it as a preference.
 */
export function saysItLasts(request: string) {
  return !FOR_NOW.test(request) && (DURABLE_MARKER.test(request) || LASTING.test(request))
}

const STOP_WORDS = new Set(["the", "and", "for", "with", "that", "this", "una", "uno", "unos", "unas", "con", "del", "las", "los", "por", "para", "que", "dame", "user", "usuario"])

const words = (text: string) => new Set(text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 3 && !STOP_WORDS.has(word)))

/**
 * Whether `fact` only restates what the user asked for in this turn: at least half of its distinctive words (and three of
 * them) already appear in `request`, and the request has no standing-instruction marker. Such a "memory" is the current
 * task, not a durable fact, so it is asked about instead of saved silently. It never decides on intent beyond that overlap.
 */
export function restatesRequest(request: string, fact: string) {
  if (!request.trim() || DURABLE_MARKER.test(request)) return false
  const asked = words(request)
  const stated = [...words(fact)]
  if (stated.length === 0) return false
  const shared = stated.filter((word) => asked.has(word)).length
  return shared >= 3 && shared / stated.length >= 0.5
}

export function memoryWrite(name: string, args: unknown) {
  if (!["memory", "memory_graph", "remember"].includes(name)) return false
  const action = (args as { action?: string } | undefined)?.action
  return name === "remember" || ["add", "upsert_fact", "propose", "update", "delete", "link"].includes(action ?? "")
}
