import { readFileSync, statSync } from "node:fs"
import path from "node:path"

/**
 * Approval in plain words (docs/workflows.md). A `workflow_script` whose meta says `userApproval: true` starts without an approval
 * card when the user's own latest message in the session approves it and names whatever the script does that cannot be undone.
 *
 * The message comes from the store's `userMessages` (origin `tui` only), never from the model, so a model cannot write it. The
 * test is deliberately narrow: a short message with an approval word, no question or negation, and nothing destructive in the
 * script that the message does not name. Anything else is ambiguous and the card is asked as usual.
 */
export type TypedMessage = { id: string; text: string; at: number }

const APPROVES = /\b(apruebo|aprobad[oa]|autorizo|autorizad[oa]|luz verde|adelante|procede|proceed|approve|approved|go ahead|lgtm)\b/
/** A question or a negation makes the message ambiguous ("no apruebo", "antes de aprobar...?", "espera"). */
const DOUBT = /\?|¿|\b(no|nunca|tampoco|jamas|espera|esperate|wait|hold|not|never|don't|dont|cancel|cancela|stop|detente)\b/
const MAX_APPROVAL_CHARS = 500

const plain = (text: string) => text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")

/** Whether a message approves in plain words: short, an approval word, no doubt. */
export function approvesInPlainWords(text: string): boolean {
  const value = plain(text).trim()
  return value.length > 0 && value.length <= MAX_APPROVAL_CHARS && APPROVES.test(value) && !DOUBT.test(value)
}

/** What a script may do that cannot be undone, found in its source, and the words with which a user names it. */
const IRREVERSIBLE: ReadonlyArray<{ what: string; inScript: RegExp; named: RegExp }> = [
  { what: "push", inScript: /\bpush\b/, named: /\b(push|sube|subir|subas|subelo|publica|publicar|publish)\b/ },
  { what: "force", inScript: /--force|push\s+-f\b/, named: /\b(force|forz\w*)\b/ },
  { what: "delete", inScript: /\brm\b|\brmdir\b|git\s+clean|reset\s+--hard|branch\s+-d\b|drop\s+table|delete\s+from|\btruncate\b|\bdelete\b|\bunlink\b/, named: /\b(borr\w*|elimin\w*|delete\w*|remove|rm|limpi\w*|clean|reset|drop|trunc\w*)\b/ },
  { what: "publish", inScript: /\bdeploy\w*|\bpublish\w*|gh\s+release|\brelease\b/, named: /\b(deploy\w*|despleg\w*|publi\w*|release|lanz\w*|sube|subir)\b/ },
  { what: "merge", inScript: /gh\s+pr\s+merge|git\s+merge|strategy\s*:\s*["']apply["']/, named: /\b(merge\w*|fusion\w*|integr\w*|aplica\w*|apply)\b/ },
]

/** What the script does that the message must name, or an empty list. */
export function unnamedIrreversible(source: string, message: string): string[] {
  const code = plain(source)
  const said = plain(message)
  return IRREVERSIBLE.filter((entry) => entry.inScript.test(code) && !entry.named.test(said)).map((entry) => entry.what)
}

/** The text of the script's `export const meta = { ... }` literal: braces matched outside strings and comments. */
function metaLiteral(source: string): string | undefined {
  const head = /^\s*export\s+const\s+meta\s*=\s*\{/.exec(source)
  if (!head) return undefined
  let depth = 0
  for (let index = head[0].length - 1; index < source.length; index++) {
    const char = source[index]!
    if (char === '"' || char === "'" || char === "`") {
      for (index++; index < source.length && source[index] !== char; index++) if (source[index] === "\\") index++
    } else if (char === "/" && source[index + 1] === "/") index = source.indexOf("\n", index) === -1 ? source.length : source.indexOf("\n", index)
    else if (char === "/" && source[index + 1] === "*") index = source.indexOf("*/", index + 2) === -1 ? source.length : source.indexOf("*/", index + 2) + 1
    else if (char === "{") depth++
    else if (char === "}" && --depth === 0) return source.slice(head[0].length - 1, index + 1)
  }
  return undefined
}

/** Whether `meta.userApproval` is the literal `true`, read without running or parsing the script (the real parse still checks the whole meta at start). */
export function optsIntoUserApproval(source: string): boolean {
  const meta = metaLiteral(source)
  if (!meta) return false
  let depth = 0
  // Only a top-level key counts: `userApproval: true` inside `budget: {...}` or a string does not.
  for (let index = 0; index < meta.length; index++) {
    const char = meta[index]!
    if (char === '"' || char === "'" || char === "`") {
      const start = index
      for (index++; index < meta.length && meta[index] !== char; index++) if (meta[index] === "\\") index++
      if (depth === 1 && meta.slice(start + 1, index) === "userApproval" && /^\s*:\s*true\b/.test(meta.slice(index + 1))) return true
    } else if (char === "{" || char === "[") depth++
    else if (char === "}" || char === "]") depth--
    else if (depth === 1 && meta.startsWith("userApproval", index) && !/[\w$]/.test(meta[index - 1] ?? "") && /^\s*:\s*true\b/.test(meta.slice(index + "userApproval".length))) return true
  }
  return false
}

/** A saved script's source (`workflows/<name>.js`, a later layer replacing an earlier one), read synchronously and bounded. */
export function savedScriptSource(layers: ReadonlyArray<{ dir: string }>, name: string): string | undefined {
  if (!/^[a-z0-9][a-z0-9._-]{0,39}$/.test(name)) return undefined
  let found: string | undefined
  for (const layer of layers) {
    const file = path.join(layer.dir, "workflows", `${name}.js`)
    try {
      if (statSync(file).size <= 48 * 1024) found = readFileSync(file, "utf8")
    } catch {}
  }
  return found
}

/**
 * The user's message that approves this script, or undefined (the card is asked). `latest` is the newest message the person typed
 * in the session: an older approval does not carry over a newer, different message.
 */
export function userApprovalFor(input: { source: string | undefined; latest: TypedMessage | undefined }): TypedMessage | undefined {
  const { source, latest } = input
  if (!source || !latest || !optsIntoUserApproval(source)) return undefined
  if (!approvesInPlainWords(latest.text)) return undefined
  return unnamedIrreversible(source, latest.text).length ? undefined : latest
}
