import { detectLanguage, isAutoLanguage, latinScores } from "./pr-review/language"

/**
 * The `language` setting (docs/prompt-modes.md) as the one short line an engine adds to each user message, out of the transcript: a long
 * stretch of tool output in another language then does not move the replies to it. A name is used as it is. `auto` (or unset) names
 * the language of the user's latest message, judged here with no model call; when the message is too short or unclear the line asks
 * for the user's own language without naming one.
 */
export const UNSURE_LINE = "Reply in the user's language."

/** Distinctive words of short chat messages ("dime", "hazlo", "merci"), for a message too short for `detectLanguage`. */
const SHORT: ReadonlyArray<{ language: string; words: ReadonlySet<string>; marks?: RegExp }> = [
  { language: "Spanish", words: new Set("dime hazlo hazme sigue dale gracias qué cómo cuál está están pero también ahora ayuda puedes quiero necesito arregla haz mira oye bueno vale listo sí".split(" ")), marks: /[ñ¿¡]/u },
  { language: "Portuguese", words: new Set("você obrigado obrigada faz faça isso então ainda pode tá beleza não".split(" ")), marks: /[ãõ]/u },
  { language: "French", words: new Set("merci oui fais peux pourquoi comment voilà d'accord c'est je tu vous".split(" ")), marks: /[œ]/u },
  { language: "English", words: new Set("the please thanks what why how you it this that do does can yes".split(" ")) },
]

/** The language of a short message: the one with the most distinctive words or marks in it, when it clearly leads. */
function shortLanguage(text: string): string | undefined {
  const sample = text.slice(0, 2_000).toLowerCase()
  const tokens = sample.match(/[\p{L}\p{M}'’]+/gu) ?? []
  const scores = SHORT.map((entry) => ({ language: entry.language, score: tokens.filter((token) => entry.words.has(token)).length + (entry.marks?.test(sample) ? 1 : 0) })).sort((a, b) => b.score - a.score)
  return scores[0]!.score > scores[1]!.score ? scores[0]!.language : undefined
}

/**
 * The language of the user's message, or undefined when it is not clear. The short-message words only decide among the languages
 * the full word lists rank first: "rename tu title chat para que…" ties Spanish and Portuguese there, and its "tu" must not make it French.
 */
export function messageLanguage(text: string): string | undefined {
  const detected = detectLanguage(text)
  if (detected) return detected
  const short = shortLanguage(text)
  if (!short) return undefined
  const scores = latinScores(text)
  const top = scores[0]?.score ?? 0
  return top === 0 || scores.some((entry) => entry.language === short && entry.score === top) ? short : undefined
}

/** The line for one turn: `setting` is the `language` setting (or a run's fixed language), `text` the user's latest message. */
export function replyLanguageLine(setting: string | undefined, text: string, remembered?: string): string {
  const named = setting?.trim()
  if (named && !isAutoLanguage(named)) return `Reply in ${named}.`
  const detected = messageLanguage(text) ?? remembered
  return detected ? `Reply in ${detected}.` : UNSURE_LINE
}

/**
 * A wake-up an engine sends in the user's place: Claude Code's `<task-notification>` and the like, a tagged block in English
 * whatever the user writes. It says nothing about the user's language.
 */
export function isMachineNotice(text: string): boolean {
  const tag = /^\s*<([a-z][\w-]*)[^>]*>[\s\S]*<\/\1>\s*$/i.exec(text)?.[1]?.toLowerCase()
  return tag !== undefined && MACHINE_ENVELOPES.test(tag)
}

/** The envelopes engines wrap their own wake-ups in; a user's `<request>…</request>` is the user's words. */
const MACHINE_ENVELOPES = /^(?:task-notification|system-reminder|local-command-[a-z-]+|command-[a-z-]+|bash-[a-z-]+|monitor-[a-z-]+|user-prompt-submit-hook|cross-session-message)$/

/**
 * The user's own words in a message that comments on an answer, or in several sent together (`<mendcode_comments>`, apps/cli/src/view/reply-comments.ts): the
 * envelope's explanation is English and the quotes are the model's words, so only the comments, the note and what surrounds them count.
 * A quote is verbatim, closing tags included, inside a fence nothing in it closes: the quotes go first, and a tag left is the format's.
 * A quote is known by its tag, which a comment cannot write, so a fence the user left open never pairs with one. The user's own
 * fenced code names no language and goes too, within its comment. A custom entry (`commentEntry`) may have no tags: there every fenced block goes.
 * A custom envelope can hold an introduction or the user's untagged note, which look the same here: `said` leaves both out when
 * the comments are tagged, and `whole` keeps them, for when `said` names no language.
 */
export function commentWords(text: string): { said: string; whole: string } {
  const start = text.search(/^<mendcode_comments(?: [^<>\n]*)?>$/m)
  if (start < 0) return { said: text, whole: text }
  const sent = text.slice(start)
  const tagged = sent.replace(/^<quote\b[^>\n]*>\n(`{3,})\n[\s\S]*?\n\1\n<\/quote>$/gm, " ")
  const unquoted = tagged !== sent
    ? tagged.replace(/^(`{3,})[^`\n]*\n(?:(?!^<\/?(?:comment|note)\b)[\s\S])*?\n\1$/gm, " ")
    : sent.replace(/^(`{3,})[^`\n]*\n[\s\S]*?\n\1$/gm, " ")
  const words = (pick: (body: string) => string) => text.slice(0, start) + unquoted.replace(/<mendcode_comments\b[^>]*>([\s\S]*?)<\/mendcode_comments>/g, (_all, body: string) =>
    pick(body.replace(COMMENTS_PREFACE, " ")).replace(/<\/?(?:comment|note|quote)\b[^>]*>/g, " "))
  return {
    said: words((body) => (/^<comment n="/m.test(body) ? (body.match(/^<(comment|note)\b[^>\n]*>\n[\s\S]*?\n<\/\1>$/gm) ?? []).join("\n") : body)),
    whole: words((body) => body),
  }
}

/** The envelope's explanation (`PREFACE`, apps/cli/src/view/reply-comments.ts; Space writes the same line). */
const COMMENTS_PREFACE = /^Comments on your answer\. Each <comment> has a verbatim <quote>.*$/m

/**
 * `replyLanguageLine` per session: the language last found in the user's own words is kept, so a notice or a message too short or
 * mixed to judge keeps the replies where the user left them instead of following the notice's English or a guess.
 */
export function createReplyLanguage() {
  const last = new Map<string, string>()
  return (sessionId: string, setting: string | undefined, message: string): string => {
    if (isMachineNotice(message)) return replyLanguageLine(setting, "", last.get(sessionId))
    const { said, whole } = commentWords(message)
    const detected = messageLanguage(said) ?? (whole === said ? undefined : messageLanguage(whole))
    if (detected) {
      last.delete(sessionId)
      last.set(sessionId, detected)
      // Bounded: the oldest sessions are forgotten first.
      if (last.size > 500) last.delete(last.keys().next().value!)
    }
    return replyLanguageLine(setting, said, last.get(sessionId))
  }
}
