import type { Line, Span } from "../../ui/theme"
import { counted, joined, muted, runsOnly, span, type CommandReader } from "./types"

/** Adding and removing packages: how many came and went, the ones asked for by name, and what the manager warns about. */
const CALL = /(?:^|&&|;|\n)\s*(?:[A-Z_]+=\S*\s+)*(?:(?:bun|npm|pnpm|yarn)\s+(?:install|i|ci|add|remove|rm|uninstall|update|up)|(?:python3?\s+-m\s+)?pip3?\s+install|uv\s+(?:add|sync|pip\s+install))\b/
const NOISE = /^(?:bun (?:install|add|remove|update) v|Resolving|Progress:|Lockfile |Saved lockfile|up to date|Already up to date|Collecting |Downloading |Requirement already|\s*(?:run|To address|npm audit|npm fund)|\d+ packages? are looking for funding|[+-]+$)/

export const installReader: CommandReader = {
  id: "install",
  read(command, lines) {
    if (!CALL.test(command) || !runsOnly(command, "bun|npm|pnpm|yarn|python3?|pip3?|uv")) return undefined
    const rows: Line[] = []
    const warnings: Line[] = []
    let added = 0
    let removed = 0
    let same = false
    let weak: string | undefined
    let m: RegExpExecArray | null
    for (const line of lines) {
      if ((m = /^\s?([+-]) (\S+?)(?:@| )(v?\d\S*)(.*)$/.exec(line))) rows.push([span(`${m[1]} `, m[1] === "+" ? "success" : "error", { bold: true }), span(m[2]!), muted(` ${m[3]}${m[4]}`)])
      else if ((m = /^installed (\S+)@(\d\S*)/.exec(line))) rows.push([span("+ ", "success", { bold: true }), span(m[1]!), muted(` ${m[2]}`)])
      else if ((m = /^Successfully installed (.+)$/.exec(line))) for (const name of m[1]!.split(" ")) { added++; rows.push([span("+ ", "success", { bold: true }), span(name.replace(/-(\d\S*)$/, "")), muted(` ${/-(\d\S*)$/.exec(name)?.[1] ?? ""}`)]) }
      else if ((m = /^(\d+) packages? installed/.exec(line))) added = Number(m[1])
      else if ((m = /^(\d+) packages? removed/.exec(line))) removed = Number(m[1])
      else if ((m = /^Packages: (?:\+(\d+))?\s*(?:-(\d+))?/.exec(line))) { added = Number(m[1] ?? 0); removed = Number(m[2] ?? 0) }
      else if (/^(?:added|removed|changed) \d+ packages?/.test(line)) { added = Number(/added (\d+)/.exec(line)?.[1] ?? 0); removed = Number(/removed (\d+)/.exec(line)?.[1] ?? 0); same = !added && !removed }
      else if (/\(no changes\)|^up to date\b|^Already up to date/.test(line)) same = true
      else if ((m = /^(\d+) (?:\w+ severity )?vulnerabilit(?:y|ies)/.exec(line)) && m[1] !== "0") weak = counted(Number(m[1]), "vulnerability", "vulnerabilities")
      else if (/^\s*(?:npm warn|warn(?:ing)?:?|WARN)\s/i.test(line)) warnings.push([span(line.trim().replace(/^(?:npm warn|warn(?:ing)?:?)\s+/i, ""), "warning")])
      else if (!NOISE.test(line) && /\berror\b/i.test(line)) warnings.push([span(line.trim(), "error")])
    }
    const facts: Span[][] = []
    if (added || removed) facts.push([...(added ? [span(`+${added}`, "success")] : []), ...(removed ? [span(`${added ? " " : ""}-${removed}`, "error")] : []), muted(added + removed === 1 ? " package" : " packages")])
    else if (same && !rows.length) facts.push([muted("no changes")])
    if (weak) facts.push([span(weak, "warning")])
    return facts.length || rows.length ? { facts: joined(facts), rows: [...rows, ...warnings] } : undefined
  },
}
