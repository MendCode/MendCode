import { readFileSync, statSync } from "node:fs"
import path from "node:path"
// The literal parse alone (a module with no imports): the workflows package itself stays out of the daemon's start.
import { splitScript } from "@mendcode/workflows/script-source"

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
/**
 * A question, a negation or a condition makes the message ambiguous ("no apruebo", "antes de aprobar...?", "espera", "I will approve
 * after the review", "apruebo si pasa la revisión"): approval that waits on something, or that is only reported or promised, keeps the card.
 */
const DOUBT = /\?|¿|\b(no|nunca|tampoco|jamas|espera|esperate|wait|hold|not|never|don't|dont|cancel|cancela|stop|detente|if|when|once|unless|until|after|before|later|will|would|could|should|might|maybe|perhaps|i'll|ill|cuando|unless|salvo|excepto|hasta|despues de|luego de|antes de|primero|mas tarde|quiza\w*|tal vez|podria\w*|deberia\w*|voy a|vamos a|aprobare|autorizare|si (pasa|sale|funciona|esta|todo|no|el|la|los|las|hay|termina|revisas|revisan|lo|me))\b/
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

/** Whether `meta.userApproval` is `true` in the meta the script runs with: the same literal parse the start uses (comments skipped, the last of a repeated key wins). */
export function optsIntoUserApproval(source: string): boolean {
  const split = splitScript(source)
  return split.ok && typeof split.meta === "object" && split.meta !== null && (split.meta as Record<string, unknown>).userApproval === true
}

/**
 * Whether every `check(...)` of the script runs a command written in it whole: a plain string literal, alone as the first argument.
 * A command made at run time (`args.command`, a variable, `"git " + x`, a template with `${}`) cannot be named by any message, so it
 * keeps the card. Text that only mentions `check(` in a prompt makes the same choice: the card is asked.
 */
export function commandsAreLiteral(source: string): boolean {
  const call = /\bcheck\s*\(\s*/g
  for (let found = call.exec(source); found; found = call.exec(source)) {
    let index = found.index + found[0].length
    const quote = source[index]
    if (quote !== '"' && quote !== "'" && quote !== "`") return false
    for (index++; index < source.length && source[index] !== quote; index++) {
      if (source[index] === "\\") index++
      else if (quote === "`" && source[index] === "$" && source[index + 1] === "{") return false
    }
    if (index >= source.length) return false
    const after = /^\s*([,)])/.exec(source.slice(index + 1))
    if (!after) return false
  }
  return true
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
  if (!source || !latest || !optsIntoUserApproval(source) || !commandsAreLiteral(source)) return undefined
  if (!approvesInPlainWords(latest.text)) return undefined
  return unnamedIrreversible(source, latest.text).length ? undefined : latest
}
