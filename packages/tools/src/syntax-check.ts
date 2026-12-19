import { readFile, stat } from "node:fs/promises"
import { extname, isAbsolute, relative, resolve, sep } from "node:path"
import { jsonErrorOffset, lineAndColumn, tomlErrorLine } from "./syntax-position"

/**
 * Syntax check after a write (docs/syntax-check.md): the files an edit tool changed are parsed with what the Bun runtime already
 * carries (its transpiler, JSONC, YAML and TOML parsers). A clean file adds nothing to the result; a broken one adds a few
 * `file:line:col message` lines. No process is started, nothing is installed, and a parser is created on the first file of its language.
 */

export type SyntaxLanguage = "ts" | "tsx" | "jsx" | "json" | "yaml" | "toml"
export type SyntaxProblem = { line?: number; column?: number; message: string }

export const SYNTAX_CHECK_LIMITS = {
  /**
   * Larger files are skipped. Parsing is synchronous, so the size bounds its time (about 2 ms at this size), and Bun's parser keeps
   * the memory of the largest file it parsed (about 5 MB at this size, 13 MB at 680 KB).
   */
  maxBytes: 256 * 1024,
  /** Reading the files and parsing them stop once a call has spent this long; the files left are not checked. */
  budgetMs: 250,
  maxFiles: 5,
  maxErrorsPerFile: 3,
  maxLines: 10,
  maxMessageChars: 160,
} as const

const LANGUAGES: Readonly<Record<string, SyntaxLanguage>> = {
  ".ts": "ts", ".mts": "ts", ".cts": "ts", ".tsx": "tsx",
  // Plain JavaScript files often hold JSX; the JSX loader parses both.
  ".js": "jsx", ".mjs": "jsx", ".cjs": "jsx", ".jsx": "jsx",
  ".json": "json", ".jsonc": "json", ".ipynb": "json",
  ".yaml": "yaml", ".yml": "yaml",
  ".toml": "toml",
}

/** The language a path is checked as, or undefined when no bundled parser covers it (those files are skipped silently). */
export function syntaxLanguageOf(path: string): SyntaxLanguage | undefined {
  return LANGUAGES[extname(path).toLowerCase()]
}

type Transpiler = InstanceType<typeof Bun.Transpiler>
const transpilers = new Map<"ts" | "tsx" | "jsx", Transpiler>()
/** One transpiler per loader, made on the first file that needs it. Macros off: a check never runs code from the file. */
function transpiler(loader: "ts" | "tsx" | "jsx"): Transpiler {
  let found = transpilers.get(loader)
  if (!found) transpilers.set(loader, found = new Bun.Transpiler({ loader, macro: false } as ConstructorParameters<typeof Bun.Transpiler>[0] & { macro: false }))
  return found
}

type BuildMessage = { message?: unknown; position?: { line?: unknown; column?: unknown } | null }

function problemsOf(error: unknown): SyntaxProblem[] {
  const list: BuildMessage[] = error && typeof error === "object" && Array.isArray((error as { errors?: unknown }).errors) ? (error as { errors: BuildMessage[] }).errors : [error as BuildMessage]
  return list.map((entry) => {
    const position = entry?.position
    const line = typeof position?.line === "number" && position.line > 0 ? position.line : undefined
    const column = typeof position?.column === "number" && position.column > 0 ? position.column : undefined
    const message = typeof entry?.message === "string" ? entry.message : String(entry)
    return { ...(line ? { line } : {}), ...(column ? { column } : {}), message }
  })
}

/** A bare TOML date or time, for a Bun whose parser has none (before 1.4): each becomes a number of the same length, valid as a value, a key or inside a string. */
const TOML_DATETIME = /\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:\d{2})?)?|\d{2}:\d{2}:\d{2}(?:\.\d+)?/g
let tomlDates: boolean | undefined
/** Whether this Bun's TOML parser reads dates. One that does refuses the numbers, which are longer than 64 bits. */
function tomlHasDates(): boolean {
  if (tomlDates === undefined) try { Bun.TOML.parse("day = 1979-05-27\n"); tomlDates = true } catch { tomlDates = false }
  return tomlDates
}
const parseToml = (source: string) => void Bun.TOML.parse(tomlHasDates() ? source : source.replace(TOML_DATETIME, (match) => `1${"0".repeat(match.length - 1)}`))
function tomlError(source: string): string | undefined {
  try { parseToml(source); return undefined } catch (error) { return error instanceof Error ? error.message : String(error) }
}

/** Bun 1.4's JSONC and TOML errors name the parser and no place: the name goes, the place is looked for in the text. */
function located({ problems, source, language }: { problems: SyntaxProblem[]; source: string; language: SyntaxLanguage }): SyntaxProblem[] {
  const first = problems[0]
  if (!first || first.line || (language !== "json" && language !== "toml")) return problems
  const message = first.message.replace(/^(?:JSONC|TOML) Parse error: /, "")
  // A valid 64-bit TOML integer that JavaScript cannot hold is this parser's limit, not the file's error.
  if (/losslessly represented/i.test(message)) return []
  if (language === "toml") {
    const line = tomlErrorLine(source, tomlError)
    return [{ ...(line ? { line } : {}), message }]
  }
  const offset = jsonErrorOffset(source)
  return [{ ...(offset === undefined ? {} : lineAndColumn(source, offset)), message }]
}

/** The syntax errors of `text` as `language`; empty when it parses. Never throws. */
export function checkSyntax({ text, language }: { text: string; language: SyntaxLanguage }): SyntaxProblem[] {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  try {
    switch (language) {
      case "ts": case "tsx": case "jsx":
        // A Flow-typed file is not TypeScript; the transpiler would report its annotations.
        if (/@flow\b/.test(source.slice(0, 2048))) return []
        transpiler(language).scan(source)
        return []
      case "json":
        // JSONC accepts comments and trailing commas, which many `.json` files (tsconfig, editor settings) hold.
        if (!source.trim()) return []
        Bun.JSONC.parse(source)
        return []
      case "yaml":
        Bun.YAML.parse(source)
        return []
      case "toml":
        parseToml(source)
        return []
    }
  } catch (error) {
    // Macros are off on purpose: the file's own macro imports are not its errors.
    return located({ problems: problemsOf(error).filter((problem) => !/macros? (are|is) disabled/i.test(problem.message)), source, language })
  }
}

function shownPath(cwd: string, file: string): string {
  const rel = relative(cwd, file)
  return rel && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel) ? rel : file
}

function problemLine(name: string, problem: SyntaxProblem): string {
  const where = problem.line ? `:${problem.line}${problem.column ? `:${problem.column}` : ""}` : ""
  const message = problem.message.replace(/\s+/g, " ").trim()
  const clipped = message.length > SYNTAX_CHECK_LIMITS.maxMessageChars ? `${message.slice(0, SYNTAX_CHECK_LIMITS.maxMessageChars - 1)}…` : message
  return `${name}${where} ${clipped}`
}

/**
 * Checks the written files and returns the note for the model, or undefined when every file parsed, was skipped (unknown type,
 * missing, over the size limit) or the budget ran out. `skip` names files whose errors were already reported (a language server's).
 */
export async function syntaxNotes({ cwd, paths, signal, skip }: { cwd: string; paths: string[]; signal?: AbortSignal; skip?: (shown: string) => boolean }): Promise<string | undefined> {
  const started = performance.now()
  const lines: string[] = []
  let files = 0
  for (const path of [...new Set(paths)]) {
    if (signal?.aborted || files >= SYNTAX_CHECK_LIMITS.maxFiles || lines.length >= SYNTAX_CHECK_LIMITS.maxLines) break
    if (performance.now() - started > SYNTAX_CHECK_LIMITS.budgetMs) break
    const language = syntaxLanguageOf(path)
    if (!language) continue
    const file = isAbsolute(path) ? resolve(path) : resolve(cwd, path)
    const name = shownPath(cwd, file)
    if (skip?.(name)) continue
    let text: string
    try {
      const info = await stat(file)
      if (!info.isFile() || info.size > SYNTAX_CHECK_LIMITS.maxBytes) continue
      text = await readFile(file, "utf8")
    } catch {
      continue
    }
    files++
    const problems = checkSyntax({ text, language }).slice(0, SYNTAX_CHECK_LIMITS.maxErrorsPerFile)
    for (const problem of problems) lines.push(problemLine(name, problem))
  }
  if (!lines.length) return undefined
  return `\n\nSyntax errors (the change was written; fix them):\n${lines.slice(0, SYNTAX_CHECK_LIMITS.maxLines).join("\n")}`
}
