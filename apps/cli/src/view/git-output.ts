import type { ColorName, Line, Span } from "../ui/theme"

/**
 * What a `git` command printed, read into the rows of its card in the full view: a changed file as its letter and path, a commit as its
 * hash and subject, a stat as its bar, a push as where it went. A line this does not know is shown as printed, so nothing is lost; only
 * git's own chatter (its usage hints, transfer progress) is left out. Opening the card always shows the output as it came.
 */

export type GitView = { /** What the header says: `main · 3 modified · 1 new`. */ facts: Span[]; rows: Line[] }

const COMMAND = /(?:^|&&|\|\||[;|(]|\n)\s*(?:[A-Z_]+=\S*\s+)*git\s+(?:(?:-C|-c)\s+(?:"[^"]*"|'[^']*'|\S+)\s+|--no-pager\s+|-P\s+)*([a-z-]+)/g
const KNOWN = new Set(["status", "log", "diff", "show", "commit", "push", "pull", "fetch", "merge", "branch", "stash", "switch", "checkout", "add", "rebase", "cherry-pick", "reset", "restore"])

/** Files git can list in one output before the card stops reading it: past this the plain output is as good. */
const MAX_LINES = 4000

type State = "M" | "A" | "D" | "R" | "C" | "U" | "?" | "T"
const STATE: Record<State, { fg: ColorName; word: string }> = {
  M: { fg: "warning", word: "modified" },
  A: { fg: "success", word: "new" },
  D: { fg: "error", word: "deleted" },
  R: { fg: "primary", word: "renamed" },
  C: { fg: "primary", word: "copied" },
  U: { fg: "error", word: "conflicted" },
  "?": { fg: "muted", word: "untracked" },
  T: { fg: "warning", word: "modified" },
}
const LONG: Record<string, State> = { modified: "M", "new file": "A", deleted: "D", renamed: "R", copied: "C", typechange: "T", "both modified": "U", "both added": "U", "deleted by us": "U", "deleted by them": "U", "added by us": "U", "added by them": "U" }

const CHATTER = /^(?:\s*\(use "git |(?:remote: )?(?:Enumerating|Counting|Compressing|Writing|Resolving|Receiving|Unpacking) |(?:remote: )?Total \d|Delta compression|remote:\s*$|index [0-9a-f]+\.\.|no changes added to commit|similarity index|(?:---|\+\+\+) |(?:new|deleted) file mode )/
const SECTION = /^(Changes to be committed|Changes not staged for commit|Untracked files|Unmerged paths):$/
const SECTION_WORD: Record<string, string> = { "Changes to be committed": "staged", "Changes not staged for commit": "not staged", "Untracked files": "untracked", "Unmerged paths": "conflicts" }

const span = (text: string, fg: ColorName = "text", extra: Partial<Span> = {}): Span => ({ text, fg, ...extra })

/** The git subcommands of a shell line this card reads; undefined when it runs none, or runs something else whose output would be mixed in. */
export function gitCommands(command: string): string[] | undefined {
  const found = [...command.matchAll(COMMAND)].map((match) => match[1]!)
  if (!found.length || !found.every((name) => KNOWN.has(name))) return undefined
  const steps = command.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, "''").split(/&&|\|\||;|\n/).map((step) => step.trim()).filter(Boolean)
  return steps.every((step) => /^(?:[A-Z_]+=\S*\s+)*(?:git|cd|export|true|echo)\b/.test(step) && !/\|\s*(?!head|tail|cat)\S/.test(step)) ? found : undefined
}

export function gitView(command: string, lines: readonly string[]): GitView | undefined {
  const names = lines.length <= MAX_LINES ? gitCommands(command) : undefined
  if (!names) return undefined
  const rows: Line[] = []
  const counts = new Map<string, number>()
  let branch: string | undefined
  let stat: Span[] | undefined
  let commits = 0
  let read = 0
  let untracked = false
  let patch = false
  let added = 0
  let removed = 0
  let entry: { hash: string; refs: string; author: string; date: string } | undefined
  const push = (...row: Line) => { rows.push(row); read++ }
  const file = (state: State, path: string, note = "") => {
    counts.set(STATE[state].word, (counts.get(STATE[state].word) ?? 0) + 1)
    push(span(`${state} `, STATE[state].fg, { bold: true }), span(path), ...(note ? [span(`  ${note}`, "muted")] : []))
  }
  const commit = (hash: string, refs: string, subject: string, tail = "") => {
    commits++
    push(span(`${hash.slice(0, 9)} `, "primary"), span(subject), ...(refs ? [span(`  ${refs}`, "success")] : []), ...(tail ? [span(`  ${tail}`, "muted")] : []))
  }
  const lists = names.some((name) => name === "status" || name === "diff" || name === "show" || name === "stash")
  const logs = names.includes("log") || names.includes("show") || names.includes("branch") || names.includes("stash")

  for (const line of lines) {
    let m: RegExpExecArray | null
    if (patch && /^[-+]/.test(line) && !/^(?:---|\+\+\+) /.test(line)) {
      const add = line[0] === "+"
      if (add) added++
      else removed++
      rows.push([span(line, add ? "success" : "error")])
      continue
    }
    if ((m = /^diff --git a\/.+ b\/(.+)$/.exec(line))) {
      patch = true
      untracked = false
      push(span(m[1]!, "text", { bold: true }))
      continue
    }
    if (patch && (m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(line))) {
      rows.push([span(`line ${m[1]}`, "muted"), ...(m[2] ? [span(`  ${m[2]}`, "muted")] : [])])
      continue
    }
    if (CHATTER.test(line)) { read++; continue }
    if (patch && line.startsWith(" ")) { rows.push([span(line, "muted")]); continue }
    if (!line.trim()) { if (!entry) untracked = false; continue }
    if ((m = /^commit ([0-9a-f]{7,40})(?: \((.+)\))?$/.exec(line))) {
      patch = false
      entry = { hash: m[1]!, refs: m[2] ?? "", author: "", date: "" }
      read++
      continue
    }
    if (entry) {
      if ((m = /^Author:\s+(.*?)(?:\s+<.*>)?$/.exec(line))) { entry.author = m[1]!; continue }
      if ((m = /^Date:\s+(.*)$/.exec(line))) { entry.date = m[1]!.replace(/:\d\d (\d{4}) [-+]\d{4}$/, " $1"); continue }
      if (/^(?:Merge|AuthorDate|Commit|CommitDate):/.test(line)) continue
      if (line.startsWith("    ")) {
        commit(entry.hash, entry.refs, line.trim(), [entry.author, entry.date].filter(Boolean).join(" · "))
        entry = undefined
        continue
      }
    }
    if ((m = /^On branch (.+)$/.exec(line)) || (m = /^## (?!No commits)(.+?)(?:\.\.\.\S+)?(?: \[(.+)\])?$/.exec(line))) {
      branch = m[1]!
      if (m[2]) push(span(m[2], "muted"))
      read++
      continue
    }
    if ((m = /^HEAD detached (?:at|from) (\S+)$/.exec(line))) { branch = `detached at ${m[1]}`; read++; continue }
    if ((m = SECTION.exec(line))) {
      untracked = m[1] === "Untracked files"
      push(span(SECTION_WORD[m[1]!]!, "muted", { bold: true }))
      continue
    }
    if ((m = /^\t(?:([a-z ]+):\s+)?(.+)$/.exec(line) ?? /^ {2,}(modified|new file|deleted|renamed|both modified|both added):\s+(.+)$/.exec(line))) {
      const state = m[1] ? LONG[m[1]] : untracked ? "?" : undefined
      if (state) { file(state, m[2]!); continue }
    }
    if (untracked && (m = /^ {2}(\S.*)$/.exec(line))) { file("?", m[1]!); continue }
    if (lists && (m = /^([ MADRCUT?])([ MADRCUT?])\s(\S.*)$/.exec(line)) && `${m[1]}${m[2]}` !== "  ") {
      const pair = `${m[1]}${m[2]}`
      const state = (pair.includes("U") || pair === "AA" || pair === "DD" ? "U" : pair.trim()[0]) as State
      file(state, m[3]!, state !== "?" && m[1] !== " " ? "staged" : "")
      continue
    }
    if (lists && (m = /^([MADRCUT])\d*\t(.+)$/.exec(line))) { file(m[1] as State, m[2]!.replace("\t", " → ")); continue }
    if ((m = /^ (.+?)\s+\|\s+(\d+) ?(\+*)(-*)$/.exec(line)) || (m = /^ (.+?)\s+\|\s+(Bin.*)()()$/.exec(line))) {
      push(span(m[1]!), span(`  ${m[2]} `, "muted"), ...(m[3] ? [span(m[3], "success")] : []), ...(m[4] ? [span(m[4], "error")] : []))
      continue
    }
    if ((m = /^ (\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?$/.exec(line))) {
      stat = [span(`${m[1]} file${m[1] === "1" ? "" : "s"}`, "muted"), ...(m[2] ? [span(` +${m[2]}`, "success")] : []), ...(m[3] ? [span(` -${m[3]}`, "error")] : [])]
      read++
      continue
    }
    if ((m = /^\[(.+?)(?: \(root-commit\))? ([0-9a-f]{7,40})\] (.+)$/.exec(line))) {
      branch = m[1]!
      commit(m[2]!, "", m[3]!)
      continue
    }
    if ((m = /^ ?[ *+!-]? ?(?:\[new (?:branch|tag)\]|[0-9a-f]{7,40}\.{2,3}[0-9a-f]{7,40}|\[(?:up to date|rejected|deleted)\])\s+(\S+)\s+->\s+(\S+)(.*)$/.exec(line))) {
      const bad = line.includes("[rejected]")
      push(span(bad ? "rejected " : "", "error", { bold: true }), span(m[1]!), span(" → ", "muted"), span(m[2]!, bad ? "error" : "success"), ...(m[3]?.trim() ? [span(`  ${m[3].trim()}`, "muted")] : []))
      continue
    }
    if ((m = /^(?:To|From) (\S+)$/.exec(line))) { push(span(m[1]!.replace(/^(?:https:\/\/|git@)(?:[^@/]*@)?/, "").replace(/\.git$/, ""), "muted")); continue }
    if (names.includes("branch") && (m = /^([*+ ]) (\S+)\s+([0-9a-f]{7,40}) (.*)$/.exec(line))) {
      push(span(m[2]!, m[1] === "*" ? "success" : "text", m[1] === "*" ? { bold: true } : {}), span(`  ${m[3]!.slice(0, 9)} `, "primary"), span(m[4]!, "muted"))
      continue
    }
    if (logs && (m = /^(?:[*|\\/ ]*\* )?([0-9a-f]{7,40}) (?:\((.+?)\) )?(\S.*)$/.exec(line))) { commit(m[1]!, m[2] ?? "", m[3]!); continue }
    if (/^nothing (?:to commit|added to commit)|working tree clean/.test(line)) { push(span("working tree clean", "success")); continue }
    rows.push([span(line, /^(?:error|fatal|CONFLICT)\b/.test(line) ? "error" : /^(?:warning|hint):/.test(line) ? "warning" : "muted")])
  }
  if (!read) return undefined
  const facts: Span[][] = []
  if (branch) facts.push([span(branch, "text")])
  for (const [word, count] of counts) facts.push([span(`${count} ${word}`, "muted")])
  if (commits > 1) facts.push([span(`${commits} commits`, "muted")])
  if (stat) facts.push(stat)
  else if (added || removed) facts.push([span(`+${added}`, "success"), span(` -${removed}`, "error")])
  return { facts: facts.flatMap((fact, at) => (at ? [span(" · ", "muted"), ...fact] : fact)), rows: rows.map((row) => row.filter((part) => part.text)) }
}
