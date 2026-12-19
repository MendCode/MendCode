/**
 * Where a JSON or TOML text breaks. Bun's parsers say what is wrong but, since 1.4, not where; this runs only for a file they already
 * refused, and only finds the place.
 */

type Expecting = "value" | "valueOrClose" | "key" | "colon" | "next" | "end"
const SKIP = /(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)+/y
const TOKEN = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?(?![\w.])|(?:true|false|null)(?!\w)|[{}[\],:]/y

/** The part of a string before what breaks it: an escape JSON has not, a raw control character, or the end of the text. */
const STRING_HEAD = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*/y

/** The offset of the first token that does not belong in `text` as JSON with comments and trailing commas (its length when it ends too soon); undefined when it reads whole. */
export function jsonErrorOffset(text: string): number | undefined {
  const open: Array<"{" | "["> = []
  let expecting: Expecting = "value"
  let at = 0
  for (;;) {
    SKIP.lastIndex = at
    if (SKIP.test(text)) at = SKIP.lastIndex
    if (at >= text.length) return expecting === "end" ? undefined : text.length
    TOKEN.lastIndex = at
    const token = TOKEN.exec(text)?.[0]
    if (token === undefined) {
      STRING_HEAD.lastIndex = at
      // Inside a string that a bad character or escape breaks, the place is that character; one that only never closes is named by its start.
      const broken = STRING_HEAD.exec(text) ? STRING_HEAD.lastIndex : at
      return broken < text.length && text[broken] !== "\n" ? broken : at
    }
    const inside = open.at(-1)
    const closes = token === (inside === "{" ? "}" : "]") && inside !== undefined
    if (closes && (expecting === "next" || expecting === "key" || expecting === "valueOrClose")) {
      open.pop()
      expecting = open.length ? "next" : "end"
    } else if (expecting === "value" || expecting === "valueOrClose") {
      if (token === "{") { open.push("{"); expecting = "key" }
      else if (token === "[") { open.push("["); expecting = "valueOrClose" }
      else if (/^[}\],:]$/.test(token)) return at
      else expecting = open.length ? "next" : "end"
    } else if (expecting === "key") {
      if (!token.startsWith("\"")) return at
      expecting = "colon"
    } else if (expecting === "colon") {
      if (token !== ":") return at
      expecting = "value"
    } else if (expecting === "next") {
      if (token !== ",") return at
      expecting = inside === "{" ? "key" : "valueOrClose"
    } else return at
    at += token.length
  }
}

/** The 1-based line and column of an offset. */
export function lineAndColumn(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, offset)
  return { line: before.split("\n").length, column: offset - before.lastIndexOf("\n") }
}

/**
 * The line a TOML parser stopped on: the first line whose text up to it gives the same error as the whole file (found by halving, about
 * a dozen parses). A value or string still open where the file ends is an error of its last line. `errorOf` answers a text's error.
 */
export function tomlErrorLine(text: string, errorOf: (text: string) => string | undefined): number | undefined {
  const whole = errorOf(text)
  if (whole === undefined) return undefined
  const lines = text.split("\n")
  while (lines.length > 1 && lines.at(-1)!.trim() === "") lines.pop()
  const last = lines.length
  // What follows the end changes the error only when the parser read that far: it was still waiting for something.
  if ([`${text}\n"""\n`, `${text}\n'''\n`, `${text}\n]\n`].some((longer) => errorOf(longer) !== whole)) return last
  let [low, high] = [0, last]
  while (high - low > 1) {
    const middle = (low + high) >> 1
    if (errorOf(`${lines.slice(0, middle).join("\n")}\n`) === whole) high = middle
    else low = middle
  }
  return high
}
