import type { MemoryEntry } from "@mendcode/protocol"

/** Case, spacing, punctuation and accents do not make a different memory. */
export const normalizeMemoryText = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()

const literalValues = (text: string) => JSON.stringify((JSON.parse(literalArguments(text)) as [number, string][]).map(([, value]) => value))

/** Keep literal arguments intact, including spaces inside quotes. Count from the end so a leading negation can vary. */
export function literalArguments(text: string) {
  const tokens = text.trim().replace(/[.!?…]+$/u, "").match(/"[^"]*"|'[^']*'|`[^`]*`|“[^”]*”|‘[^’]*’|«[^»]*»|\S+/gu) ?? []
  const literals: [number, string][] = []
  // A word in capitals is a name at the end of a rule or after the noun it names; elsewhere, or in a shouted text, it is emphasis.
  const shouted = tokens.some((token) => /^(?:THE|IS|ARE|EL|LA|LOS|LAS|ES|SON)$/.test(token))
  for (const [index, token] of tokens.entries()) {
    const value = token.replace(/[,;]$/, "").replace(/^(\p{L}+)['’]s$/iu, "$1")
    const names = !shouted && (index === tokens.length - 1 || /^(?:branch|rama|tag|etiqueta|variable|file|archivo|folder|carpeta|service|servicio|to|from|a|de|export|exporta|unset|set|env)$/i.test(tokens[index - 1] ?? "") || /^(?:env|environment|variable)$/i.test(tokens[index + 1] ?? ""))
    if (!names && /^\p{Lu}{2,}$/u.test(value)) continue
    if (/^(?:NEVER|ALWAYS|NUNCA|SIEMPRE|NO|NOT|JAMÁS|MUST|SHOULD|DEBE|DEBERÍA)$/.test(value) || /^(?:do|does|ca|should|must|would|could|is|are|did)n['’]t$/i.test(value)) continue
    if (value === "TEST" && tokens[index - 1]?.toLowerCase() === "bun") continue
    if (/[^\p{L}\p{M}]|.\p{Lu}/u.test(value)) literals.push([tokens.length - index, value])
    else if (/\p{M}/u.test(value.normalize("NFD")) && !/^(sé|jamás)$/i.test(value)) literals.push([tokens.length - index, value.toLowerCase().normalize("NFC")])
  }
  return JSON.stringify(literals)
}

/**
 * The memory a new proposal repeats: same normalized text in any scope the caller can see (user and project) and in any status,
 * archived included, so something the user rejected or Dream archived is not proposed again. Revisions and assistant drafts are
 * not memories of their own.
 */
export function findDuplicate(entries: readonly MemoryEntry[], text: string): MemoryEntry | undefined {
  const key = normalizeMemoryText(text)
  if (!key) return undefined
  const literals = literalArguments(text)
  return entries.find((entry) => entry.kind !== "update" && entry.kind !== "archive" && !entry.details?.action && normalizeMemoryText(entry.text) === key && literalArguments(entry.text) === literals)
}

/** Words that carry no topic of their own, in the two languages the memories are written in. */
const FILLER = new Set(["the", "and", "for", "with", "that", "this", "always", "never", "should", "must", "use", "when", "siempre", "nunca", "que", "las", "los", "una", "con", "para", "por", "del", "sea", "sean", "debe", "cuando", "usar", "usa", "user", "usuario", "usuaria", "prefers", "wants", "prefiere", "quiere"])

/** The topic words of a memory: accents and case folded, filler dropped, each cut to six letters so "responde" and "responder" meet. */
export function memoryStems(text: string): Set<string> {
  const stems = new Set<string>()
  for (const word of normalizeMemoryText(text).split(" ")) if (word.length >= 3 && !FILLER.has(word)) stems.add(word.slice(0, 6))
  return stems
}

/** A text cut at its punctuation: what a negation turns around ends there. */
const clausesOf = (text: string) => text.split(/[.!?;:…]+(?=\s|$)|[,()¿¡\n—]+|\s[-–]+\s/u).filter((clause) => normalizeMemoryText(clause))
const negates = (clause: string) => normalizeMemoryText(clause).split(" ").some((word) => NEGATIONS.has(word))

/** Wording that can turn a quote around in more ways than the clauses below can follow. */
const UNSURE = /\b(?:en vez de|en lugar de|instead of|rather than|dej(?:a|ar|e|en|emos) de|stop|prohibid[oa]|prohibited|forbidden|tampoco|neither|nada de|odio|hate)\b/
const unsure = (quote: string) => /[?¿]/.test(quote) || quote.split(/[.!;\n]+(?=\s|$)|\n/).some((sentence) => {
  const words = normalizeMemoryText(sentence)
  return UNSURE.test(words) || words.split(" ").filter((word) => NEGATIONS.has(word)).length > 1
})

/**
 * Whether the quote is about the fact: at least half of its topic words, its numbers, and nothing turned around. Clause by clause:
 * one that negates needs a clause of the quote that forbids the same, one that asks needs a clause that negates nothing. A quote
 * that shows nothing, or leaves a doubt, waits for the user.
 */
export function quoteSupports(memory: { text: string; quote?: string | undefined }) {
  const [said, quoted] = [memoryStems(memory.text), memoryStems(memory.quote ?? "")]
  const shares = (stems: ReadonlySet<string>, other: ReadonlySet<string>) => overlap(stems, other) * 2 >= stems.size
  if (!said.size || !shares(said, quoted) || unsure(memory.quote ?? "")) return false
  const numbers = new Set(numbersOf(memory.quote ?? "").split(" "))
  // Only a quote that names numbers can contradict one: "port 80" against "port 81".
  if (!numbers.has("") && numbersOf(memory.text).split(" ").some((number) => number && !numbers.has(number))) return false
  let heard = clausesOf(memory.quote ?? "")
  // "never, ever, use npm": a negation cut off from what it forbids leaves the whole quote in one. A leading "no" is an answer.
  if (heard.some((clause, index) => negates(clause) && !forbiddenWords(clause).size && !(index === 0 && normalizeMemoryText(clause) === "no"))) heard = [memory.quote!]
  const quotes = heard.map((clause) => ({ stems: memoryStems(clause), negative: negates(clause), denied: forbiddenWords(clause) }))
  const rules = clausesOf(memory.text).map((clause) => ({ stems: memoryStems(clause), negative: negates(clause), denied: forbiddenWords(clause) }))
  const denied = new Set(rules.flatMap((rule) => [...rule.denied]))
  if (quotes.some((clause) => [...clause.denied].some((word) => said.has(word) && !denied.has(word)))) return false
  const negative = rules.some((rule) => rule.negative)
  return rules.every((rule) => {
    // "never deploy to staging, always deploy to production": a word the prohibition lacks and the quote asks for is another target.
    const asked = (word: string) => quotes.some((clause) => !clause.negative && clause.stems.has(word))
    if (rule.negative) return rule.denied.size > 0 && quotes.some((clause) => shares(rule.stems, clause.stems) && [...rule.denied].every((word) => clause.denied.has(word)) && ![...rule.stems].some((word) => !clause.stems.has(word) && asked(word)))
    // "In this project, never push": the part of a rule that negates nothing may sit in the clause that does.
    return !rule.stems.size || quotes.some((clause) => (!clause.negative || negative) && shares(rule.stems, clause.stems) && ![...rule.stems].some((word) => clause.denied.has(word)))
  })
}

const overlap = (a: ReadonlySet<string>, b: ReadonlySet<string>) => { let common = 0; for (const word of a) if (b.has(word)) common++; return common }

/** The numbers a memory names ("script 2", "port 3001", "v1.4"): two texts that differ in them are about different things. */
const numbersOf = (text: string) => normalizeMemoryText(text).split(" ").filter((word) => /\d/.test(word)).sort().join(" ")

/** Words that turn a rule around. "t" is what "don't" and the like leave once their apostrophe is gone. */
const NEGATIONS = new Set(["never", "not", "no", "t", "cannot", "avoid", "without", "nunca", "jamas", "evita", "evitar", "sin"])

/** Words that make a rule hold in fewer cases. */
const NARROWS = new Set(["only", "except", "unless", "if", "until", "solo", "solamente", "unicamente", "excepto", "salvo", "si", "hasta"])

/** Verbs that only lead to what is forbidden: "no uses npm", "I don't want X". */
const LEADING = new Set(["uses", "usen", "want", "quiero", "add"])

/** What a rule forbids: the topic word after each negation. Two texts on one topic that differ here contradict each other. */
function forbiddenWords(text: string): Set<string> {
  const words = normalizeMemoryText(text).split(" ")
  const out = new Set<string>()
  for (const [index, word] of words.entries()) {
    if (!NEGATIONS.has(word)) continue
    const next = words.slice(index + 1).find((other) => other.length >= 3 && !FILLER.has(other) && !LEADING.has(other) && !NEGATIONS.has(other))
    if (next) out.add(next.slice(0, 6))
  }
  return out
}
const forbidden = (text: string) => [...forbiddenWords(text)].sort().join(" ")

/**
 * Whether `keeper` can stand for `text` when Dream says both say the same: at least half the topic words of the shorter one in common,
 * every number of `text` kept, and nothing one forbids is what the other asks for. Dream judges the meaning; this only stops a slip.
 */
export function coveredBy(text: string, keeper: string): boolean {
  const [a, b] = [memoryStems(text), memoryStems(keeper)]
  if (!a.size || !b.size || overlap(a, b) / Math.min(a.size, b.size) < 0.5) return false
  const kept = new Set(numbersOf(keeper).split(" "))
  if (numbersOf(text).split(" ").some((number) => number && !kept.has(number))) return false
  return !turnsAround(text, keeper, a, b)
}

/** Whether one text forbids what the other asks for. */
function turnsAround(text: string, other: string, stems: ReadonlySet<string>, otherStems: ReadonlySet<string>) {
  const [denied, deniedByOther] = [forbiddenWords(text), forbiddenWords(other)]
  return [...denied].some((word) => otherStems.has(word) && !deniedByOther.has(word)) || [...deniedByOther].some((word) => stems.has(word) && !denied.has(word))
}

/**
 * Whether `keeper` says every word of `text` and little more, so `text` can go with no model to judge it: three topic words or more,
 * all of them (whole, not cut) in the keeper and in the same order, the same numbers and the same things forbidden. The order is part
 * of what a rule says ("copy staging to production"). A keeper with much more to say may be a narrower rule ("run the tests" and
 * "run the tests only on Linux, in the box"), so both stay.
 */
export function saysAllOf(text: string, keeper: string): boolean {
  const words = (value: string) => normalizeMemoryText(value).split(" ").filter((word) => word.length >= 2 && !FILLER.has(word))
  const [a, b] = [words(text), words(keeper)]
  let at = 0
  for (const word of b) if (word === a[at]) at++
  // A word that narrows the keeper makes it another rule, however short it is.
  if (b.some((word) => NARROWS.has(word) && !a.includes(word))) return false
  return new Set(a).size >= 3 && at === a.length && a.length / b.length >= 0.75 && numbersOf(text) === numbersOf(keeper) && literalValues(text) === literalValues(keeper) && forbidden(text) === forbidden(keeper)
}

export const CONFLICT_REASON = "Conflicting rule requires explicit approval"

// Negative tú commands only. An unknown ending is not evidence of a shared verb.
const AFFIRMATIVE = new Map(Object.entries({
  hagas: "haz", pongas: "pon", tengas: "ten", vengas: "ven", salgas: "sal", digas: "di", vayas: "ve", seas: "se", des: "da",
  cierres: "cierra", pruebes: "prueba", empieces: "empieza", sigas: "sigue", pidas: "pide", elijas: "elige", muestres: "muestra", vuelvas: "vuelve",
  publiques: "publica", cargues: "carga", avances: "avanza", despliegues: "despliega",
  guardes: "guarda", leas: "lee", escribas: "escribe", subas: "sube", bajes: "baja", habilites: "habilita", deshabilites: "deshabilita",
}))

/** Keep the position of the action: neither the name before it nor the arguments after it are interchangeable. */
function ruleOf(text: string) {
  const words = normalizeMemoryText(text).replace(/\b(?:do not|does not|don t|doesn t)\b/g, "never").replace(/\b(?:cannot|can t)\b/g, "can not").replace(/\b(must|should) ?n t\b/g, "$1 not").split(" ")
  // "without review" is a condition of the rule, not what turns it around: "you can, without review" against "you cannot, without review".
  const at = words.findIndex((word) => word !== "without" && word !== "sin" && (NEGATIONS.has(word) || word === "always" || word === "siempre"))
  const negative = at >= 0 && NEGATIONS.has(words[at]!)
  const explicit = at >= 0 && /^(never|not|no|nunca|jamas|always|siempre)$/.test(words[at]!)
  const action = explicit ? at : 0
  const marker = explicit ? words.splice(at, 1)[0] : undefined
  // "You must not deploy" turns "You must deploy" around, as "no puede" does "puede": around a modal, where the negation sits does not move the action.
  const position = marker && (/^(must|should|shall|may|will|can)$/.test(words[action - 1] ?? "") || /^(puede|puedes|pueden|podemos|puedo)$/.test(words[action] ?? "")) ? 0 : action
  const command = words[action] ?? ""
  const verb = marker === "no" || marker === "nunca" || marker === "jamas" ? AFFIRMATIVE.get(command) ?? command : command
  if (verb !== command) words[action] = verb
  if (/^(ejecuta|ejecutes|ejecutar)$/.test(verb)) words[action] = "ejecuta"
  if (/^(usa|usar)$/.test(verb) || verb === "uses" && negative) words[action] = "usa"
  if (/^(change|changes|move|moves)$/.test(verb) && /^(?:the )?(?:sea|water) level\b/.test(words.slice(action + 1).join(" "))) words[action] = "change"
  if (/^(cambia|mueve|cambies|muevas)$/.test(verb) && /^(?:el )?nivel (?:del mar|del agua)\b/.test(words.slice(action + 1).join(" "))) words[action] = "cambia"
  return { words, action, negative, explicit, literals: literalArguments(text.replace(/ flag set(?=[.!?…]*$)/i, " flag")), key: `${position}:${words.join(" ")}`, restricted: words.some((word) => NARROWS.has(word) || word === "when" || word === "cuando") }
}

/** Null means more than one saved target: neither replace one arbitrarily nor save another. */
export function findContradiction(entries: readonly MemoryEntry[], text: string, scope: string): MemoryEntry | null | undefined {
  const rule = ruleOf(text)
  let target: MemoryEntry | undefined
  for (const entry of entries) {
    if (entry.status !== "saved" || entry.scope !== scope || entry.kind === "update" || entry.kind === "archive" || entry.details?.action) continue
    const other = ruleOf(entry.text)
    if (rule.negative === other.negative || rule.key !== other.key || rule.literals !== other.literals || !(rule.negative ? rule : other).explicit) continue
    if (target) return null
    target = entry
  }
  return target
}

/** Fuzzy matching may ignore inflection and repeated context, not changed names or reordered arguments. */
function comparable(rule: ReturnType<typeof ruleOf>) {
  if (rule.restricted) return rule.key
  const words = rule.words.slice()
  if (rule.negative && rule.explicit) words.splice(rule.action, 0, "never")
  const terms = words.map((word) => word.replace(/^responde(?:r|rle)?$/, "responde"))
  // A second clause can repeat the first one's verb and context ("use A for tests, never use B for tests").
  if (terms[terms.indexOf("never") - 1] === "and") terms.splice(terms.indexOf("never") - 1, 1)
  const split = terms.indexOf("never")
  if (split > 0 && terms[split + 1] === terms[0]) {
    terms.splice(split + 1, 1)
    const context = terms.slice(2, split)
    if (context.length && terms.length >= split + 2 + context.length && terms.slice(-context.length).join(" ") === context.join(" ")) terms.splice(-context.length)
  }
  return terms.join(" ").replace(/ flag set$/, " flag")
}

export function findNearDuplicate(entries: readonly MemoryEntry[], text: string, scope: string): MemoryEntry | undefined {
  const rule = ruleOf(text)
  const key = comparable(rule)
  let best: MemoryEntry | undefined
  for (const entry of entries) {
    if (entry.scope !== scope || entry.kind === "update" || entry.kind === "archive" || entry.details?.action) continue
    const candidate = ruleOf(entry.text)
    if (rule.negative !== candidate.negative || rule.literals !== candidate.literals) continue
    if (rule.restricted !== candidate.restricted || key !== comparable(candidate)) continue
    if (rule.key !== candidate.key && (memoryStems(text).size < 2 || memoryStems(entry.text).size < 2)) continue
    if (entry.status === "saved") return entry
    best ??= entry
  }
  return best
}

/** The saved rules closest to what a conversation talks about, for the extractor to skip: at most `limit` lines, `chars` characters in all. */
export function closestMemories(entries: readonly MemoryEntry[], digest: string, options: { limit?: number; chars?: number; lineChars?: number } = {}): string[] {
  const topic = memoryStems(digest)
  const ranked: Array<{ text: string; score: number }> = []
  for (const entry of entries) {
    if (entry.status !== "saved" || entry.kind === "update" || entry.kind === "archive" || entry.details?.action) continue
    const stems = memoryStems(entry.text)
    if (stems.size === 0) continue
    const score = overlap(stems, topic) / stems.size
    if (score > 0) ranked.push({ text: entry.text.replace(/\s+/g, " ").trim().slice(0, options.lineChars ?? 160), score })
  }
  ranked.sort((a, b) => b.score - a.score)
  const lines: string[] = []
  let used = 0
  for (const item of ranked) {
    if (lines.length >= (options.limit ?? 10) || used + item.text.length + 3 > (options.chars ?? 800)) break
    lines.push(item.text)
    used += item.text.length + 3
  }
  return lines
}

/** The one project folder a user-scope rule names: by its folder name or, when unambiguous, a long part of it ("kontrolog" for "kontrolog-studio"). */
export function projectNamedIn(text: string, directories: readonly string[]): string | undefined {
  const haystack = ` ${normalizeMemoryText(text)} `
  const owners = new Map<string, Set<string>>()
  for (const directory of directories) {
    const name = directory.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? ""
    const full = normalizeMemoryText(name)
    for (const key of new Set([full, ...full.split(" ").filter((part) => part.length >= 6)])) if (key.length >= 4) owners.set(key, (owners.get(key) ?? new Set()).add(directory))
  }
  const found = new Set<string>()
  for (const [key, dirs] of owners) if (haystack.includes(` ${key} `) || key.length >= 6 && haystack.includes(` ${key}`)) for (const directory of dirs) found.add(directory)
  return found.size === 1 ? [...found][0] : undefined
}

/**
 * Memories ordered for Dream's review: saved ones that say nearly the same thing come first, each group together (biggest group
 * first), then the other saved ones in their order, then the rest. Dream shows the first saved ones that fit its budget, so repeats
 * are reviewed together whatever their age. Similar: topic words with Jaccard of 0.4 or more, or a shorter one of three words or
 * more whose words are 75 % in the other.
 */
export function similarFirst<T extends Pick<MemoryEntry, "text" | "status">>(entries: readonly T[]): T[] {
  const saved = entries.filter((entry) => entry.status === "saved")
  const stems = saved.map((entry) => memoryStems(entry.text))
  const root = saved.map((_, index) => index)
  const find = (index: number): number => (root[index] === index ? index : (root[index] = find(root[index]!)))
  for (let i = 0; i < saved.length; i++) {
    for (let j = i + 1; j < saved.length; j++) {
      const [a, b] = [stems[i]!, stems[j]!]
      if (a.size < 2 || b.size < 2) continue
      const common = overlap(a, b)
      if (common / (a.size + b.size - common) >= 0.4 || (Math.min(a.size, b.size) >= 3 && common / Math.min(a.size, b.size) >= 0.75)) root[find(i)] = find(j)
    }
  }
  const groups = new Map<number, T[]>()
  saved.forEach((entry, index) => groups.set(find(index), [...(groups.get(find(index)) ?? []), entry]))
  const repeated = [...groups.values()].filter((group) => group.length > 1).sort((a, b) => b.length - a.length).flat()
  const inGroups = new Set(repeated)
  return [...repeated, ...saved.filter((entry) => !inGroups.has(entry)), ...entries.filter((entry) => entry.status !== "saved")]
}
