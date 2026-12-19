import path from "node:path"
import type { CommandInput } from "@mendcode/client"
import type { SessionId } from "@mendcode/protocol"

/** `mendcode sync …` (docs/sync.md): this machine's session sync with a saved remote, the hub. */
export type SyncAutomation = {
  kind: "sync"
  action: "enable" | "disable" | "status" | "now" | "take" | "release" | "handoff" | "repair" | "hub-off" | "parity" | "follow" | "look" | "move"
  /** `move`: ignored folders that go along with the project's work, and a run that only says what it would do. */
  withPaths?: string[]
  dryRun?: boolean
  remote?: string
  id?: string
  tokenFile?: string
  pathMap?: string[]
  memories?: boolean
  settings?: boolean
  follow?: boolean
  /** `look`: the groups of the terminal profile kept in step (theme, pet, names, layout); empty turns it off. */
  look?: string[]
  /** `parity`: bring the hub level (else only compare), and what that may send. */
  apply?: boolean
  allowFlagged?: string[]
  allowCode?: boolean
}

export const SYNC_USAGE = "usage: sync enable REMOTE [--sync-token-file F] [--path-map LOCAL=REMOTE]... [--no-memories] [--no-settings] [--follow] [--look GROUPS] | disable | status | now | take ID | release ID | handoff ID | repair ID | hub-off | parity [REMOTE] [--apply] [--code] [--allow-flagged PATH]... | follow on|off | look [on|off|GROUPS]"

/** `on`, `off` or a comma list of the look groups (the same groups as packages/daemon/src/sync/look.ts). */
const LOOK_GROUPS = ["theme", "pet", "names", "layout"]
function parseLookGroups(text: string): string[] | { error: string } {
  if (text === "off") return []
  if (text === "on") return [...LOOK_GROUPS]
  const groups = text.split(",").map((word) => word.trim()).filter(Boolean)
  const unknown = groups.filter((group) => !LOOK_GROUPS.includes(group))
  return !groups.length || unknown.length ? { error: `look groups are ${LOOK_GROUPS.join(", ")} (or on, off); not ${unknown.join(", ") || "empty"}` } : [...new Set(groups)]
}

export function parseSyncAutomation(words: string[], flags: Map<string, string | true>, repeated: Map<string, string[]>): SyncAutomation | { error: string } {
  const [action, target, ...extra] = words
  if (extra.length) return { error: SYNC_USAGE }
  const enableOnly = flags.has("sync-token-file") || repeated.has("path-map") || flags.has("no-memories") || flags.has("no-settings") || flags.has("look")
  if (action !== "enable" && enableOnly) return { error: "--sync-token-file, --path-map, --no-memories, --no-settings and --look belong to sync enable (`sync look` changes the look later)" }
  if (action !== "enable" && flags.has("follow")) return { error: "--follow belongs to sync enable; `sync follow on|off` changes it later" }
  if (action !== "parity" && (flags.has("apply") || flags.has("code") || repeated.has("allow-flagged"))) return { error: "--apply, --code and --allow-flagged belong to sync parity" }
  switch (action) {
    case "enable": {
      if (!target || !/^[A-Za-z0-9_-]{1,64}$/.test(target)) return { error: "sync enable needs the name of a saved remote (mendcode remote list)" }
      const tokenFile = flags.get("sync-token-file")
      const pathMap = repeated.get("path-map") ?? []
      const lookText = flags.get("look")
      const look = lookText === undefined ? [] : typeof lookText === "string" ? parseLookGroups(lookText) : { error: "--look needs on, off or groups (theme, pet, names, layout)" }
      if ("error" in look) return look
      return { kind: "sync", action, remote: target, look, ...(typeof tokenFile === "string" ? { tokenFile } : {}), ...(pathMap.length ? { pathMap } : {}), memories: !flags.has("no-memories"), settings: !flags.has("no-settings"), follow: flags.has("follow") }
    }
    case "parity": {
      if (target && !/^[A-Za-z0-9_-]{1,64}$/.test(target)) return { error: "sync parity takes the name of a saved remote (mendcode remote list)" }
      if (flags.has("code") && !flags.has("apply")) return { error: "--code only matters with --apply" }
      if (repeated.has("allow-flagged") && !flags.has("apply")) return { error: "--allow-flagged only matters with --apply" }
      return { kind: "sync", action, ...(target ? { remote: target } : {}), apply: flags.has("apply"), allowFlagged: repeated.get("allow-flagged") ?? [], allowCode: flags.has("code") }
    }
    case "follow":
      return target === "on" || target === "off" ? { kind: "sync", action, follow: target === "on" } : { error: "usage: sync follow on|off" }
    case "look": {
      const groups = parseLookGroups(target ?? "on")
      return "error" in groups ? groups : { kind: "sync", action, look: groups }
    }
    case "disable": case "status": case "now": case "hub-off":
      return target ? { error: SYNC_USAGE } : { kind: "sync", action }
    case "take": case "release": case "handoff": case "repair":
      return target ? { kind: "sync", action, id: target } : { error: `sync ${action} needs a session ID` }
    default: return { error: SYNC_USAGE }
  }
}

export const MOVE_USAGE = "usage: move [ID] [--with PATH]... [--dry-run]"

/** `mendcode move [ID]`: a chat and its project's work to the hub in one step (docs/sync.md#move-a-chat-to-the-hub). */
export function parseMoveAutomation(words: string[], flags: Map<string, string | true>, repeated: Map<string, string[]>): SyncAutomation | { error: string } {
  if (words.length > 1) return { error: MOVE_USAGE }
  const withPaths = repeated.get("with") ?? []
  return { kind: "sync", action: "move", ...(words[0] ? { id: words[0] } : {}), withPaths, dryRun: flags.has("dry-run") }
}

type Reply = { ok: true; result: Record<string, unknown> } | { ok: false; message: string; code: string }
type Context = { dataDir: string; directory?: string; request(command: CommandInput): Promise<Reply>; result(data: Record<string, unknown>, human: string): number; fail(message: string, exit?: number): number }

const time = (at: unknown) => typeof at === "number" && at > 0 ? new Date(at).toLocaleTimeString() : "never"

function statusText(status: Record<string, unknown>) {
  if (status.mode === "off") return "Sync: off (mendcode sync enable REMOTE)\n"
  if (status.mode === "hub") {
    const leases = (status.leases ?? []) as Array<{ sessionId: string; holder: string; until: number }>
    const disk = typeof status.health === "string" && status.health ? `  WARNING: ${status.health}\n` : ""
    return `Sync: this machine is the hub\n${disk}${leases.length ? leases.map((lease) => `  ${lease.sessionId}  written on ${lease.holder} (lease until ${time(lease.until)})`).join("\n") : "  no device holds a session"}\n`
  }
  const sessions = (status.sessions ?? []) as Array<{ sessionId: string; title: string; owner: string; state: string; note?: string }>
  const away = status.away === true && typeof status.since === "number" ? ` · offline since ${time(status.since)}, retrying` : ""
  const held = typeof status.held === "number" && status.held > 0 ? ` · ${status.held} command${status.held === 1 ? "" : "s"} held, sent when it is back` : ""
  const lines = [`Sync: with ${status.remote} · ${status.connected ? "connected" : "not connected"}${away} · last round ${time(status.lastOkAt)}${status.lastError ? ` · ${status.lastError}` : ""}${held}`]
  if (typeof status.health === "string" && status.health) lines.push(`  ${status.remote}: ${status.health}`)
  const follow = status.follow as { at: number; ok: boolean; summary: string } | undefined
  if (follow) lines.push(`  hub follows this machine's configuration: ${follow.at ? `${follow.ok ? "last check" : "failed"} ${time(follow.at)} · ${follow.summary}` : "not checked yet"}`)
  const look = status.look as { groups: string[]; at: number; note?: string } | undefined
  if (look) lines.push(`  look synced: ${look.groups.join(", ")} · ${look.note ?? (look.at ? `last ${time(look.at)}` : "not checked yet")}`)
  for (const session of sessions) lines.push(`  ${session.sessionId}  ${(session.title || "untitled").slice(0, 50)}  · owned by ${session.owner}${session.note ? ` · ${session.note}` : ""}`)
  return `${lines.join("\n")}\n`
}

type ParityRow = { kind: string; item: string; state: string; note?: string }
const STATE_WORD: Record<string, string> = { same: "same", missing: "missing there", differs: "differs", state: "on/off differs", code: "code, not sent", blocked: "blocked", "hub-only": "only there", "no-tool": "not installed there" }

/** The rows that are not level, one line each, then the count of the rest. */
function parityText(result: Record<string, unknown>): string {
  const rows = ((result.after ?? result.before) as ParityRow[]) ?? []
  const versions = (result.versions ?? {}) as { here?: string; there?: string }
  const lines = [`Parity with ${result.remote}: this machine against the hub${versions.here || versions.there ? ` (MendCode ${versions.here ?? "?"} here, ${versions.there ?? "?"} there)` : ""}`]
  const open = rows.filter((row) => row.state !== "same")
  const width = Math.max(0, ...open.map((row) => row.kind.length))
  for (const row of open) lines.push(`  ${row.kind.padEnd(width)}  ${row.item}  ${STATE_WORD[row.state] ?? row.state}${row.note ? `  ${row.note}` : ""}`)
  const counts = (result.counts ?? {}) as Record<string, number>
  lines.push(`  ${rows.filter((row) => row.state === "same").length} level${open.length ? ` · ${Object.entries(counts).filter(([state, count]) => state !== "same" && count > 0).map(([state, count]) => `${count} ${STATE_WORD[state] ?? state}`).join(" · ")}` : ": nothing differs"}`)
  const done = result.import as { importId: string; summary: string; blocked: string[]; notes: string[] } | undefined
  if (done) {
    lines.push(`  applied on the hub: import ${done.importId} · ${done.summary}`, ...done.blocked.map((line) => `  blocked there: ${line}`), ...done.notes.map((line) => `  note: ${line}`), `  undo on the hub: mendcode config-bundle rollback ${done.importId}`)
    if (rows.some((row) => row.kind === "mcp" && row.state === "same")) lines.push("  MCP servers arrived pending: approve them in /mcp on the hub and sign in there; logins are per machine")
  } else if (result.applied === true) lines.push("  nothing to send")
  else if (open.some((row) => ["missing", "differs", "state"].includes(row.state))) lines.push("  bring the hub level: mendcode sync parity --apply")
  return `${lines.join("\n")}\n`
}

/**
 * `mendcode move [ID]`: the newest chat of this folder (or ID) goes to the hub with its project's work. The work goes on a branch of
 * its own (`mend/wip-*`, never the user's branch), the hub checks it out beside its clone (cloning the project there when missing),
 * and the chat is handed over to that folder. The copy here then follows the hub, as after `sync handoff`.
 */
async function move(command: SyncAutomation, ctx: Context, control: (input: Record<string, unknown>) => Promise<Reply>): Promise<number> {
  let sessionId = command.id
  let directory: string | undefined
  if (sessionId) {
    const got = await ctx.request({ type: "session.get", sessionId: sessionId as SessionId } as CommandInput)
    if (!got.ok) return ctx.fail(got.message)
    directory = (got.result.session as { directory?: string } | undefined)?.directory
  } else {
    const listed = await ctx.request({ type: "session.list", directory: ctx.directory ?? process.cwd(), roots: true, limit: 1 } as CommandInput)
    if (!listed.ok) return ctx.fail(listed.message)
    const newest = (listed.result.sessions as Array<{ sessionId: string; directory: string }> | undefined)?.[0]
    if (!newest) return ctx.fail("no chat in this folder to move; pass its ID (mendcode session list)", 64)
    sessionId = newest.sessionId
    directory = newest.directory
  }
  if (!directory) return ctx.fail(`${sessionId} has no folder to move`)
  const status = await control({ action: "status" })
  if (!status.ok) return ctx.fail(status.message)
  if (status.result.mode !== "device") return ctx.fail("sync with a hub is off on this machine: mendcode remote setup HOST --ssh USER@VPS --sync (or mendcode sync enable REMOTE)")
  const lines: string[] = []
  const { snapshotForMove } = await import("./remote-code")
  let code
  try { code = await snapshotForMove({ project: directory, withPaths: command.withPaths ?? [], dryRun: command.dryRun === true, lines }) }
  catch (error) { return ctx.fail(`${(error as Error).message}; nothing was moved`) }
  const hub = String(status.result.remote ?? "the hub")
  if (command.dryRun) return ctx.result({ sessionId, dryRun: true }, `${[...lines, `Dry run: ${sessionId} would go to ${hub}${code ? "" : " without code"}. Nothing was moved.`].join("\n")}\n`)
  const reply = await control({ action: "handoff", sessionId, ...(code ? { code: { url: code.url, project: { id: code.id, rel: code.rel }, branch: code.branch, sha: code.sha } } : {}) })
  if (!reply.ok) return ctx.fail(`${[...lines, reply.message].join("\n")}${code ? `\nThe work stays pushed on ${code.branch}; run the same command again to finish.` : ""}`)
  const there = typeof reply.result.directory === "string" ? ` in ${reply.result.directory}` : ""
  return ctx.result(reply.result, `${[...lines, `${sessionId} moved to ${String(reply.result.owner)}${there}. It runs there now; the copy here follows it (mendcode sync take ${sessionId} brings it back).`].join("\n")}\n`)
}

export async function runSyncAutomation(command: SyncAutomation, ctx: Context): Promise<number> {
  const control = async (input: Record<string, unknown>) => ctx.request({ type: "sync.control", input } as CommandInput)
  if (command.action === "move") return move(command, ctx, control)
  if (command.action === "parity") {
    const reply = await ctx.request({ type: "config.parity", input: { op: "run", ...(command.remote ? { remote: command.remote } : {}), ...(command.apply ? { apply: true } : {}), ...(command.allowFlagged?.length ? { allowFlagged: command.allowFlagged } : {}), ...(command.allowCode ? { allowCode: true } : {}) } } as CommandInput)
    if (!reply.ok) return ctx.fail(reply.message)
    return ctx.result(reply.result, parityText(reply.result))
  }
  if (command.action === "look") {
    const { readSyncConfig, writeSyncConfig } = await import("@mendcode/daemon/sync-config")
    const current = readSyncConfig(ctx.dataDir)
    if (!current) return ctx.fail("sync is off on this machine (mendcode sync enable REMOTE)")
    const look = command.look ?? []
    writeSyncConfig(ctx.dataDir, { ...current, look })
    const reloaded = await control({ action: "reload" })
    if (!reloaded.ok) return ctx.fail(reloaded.message)
    return ctx.result(reloaded.result, look.length ? `Look sync on with ${current.remote} for: ${look.join(", ")}. The profile written later wins a conflict; machine-specific keys (fonts, key protocol, folders, notifications) never travel.\n` : "Look sync off. The profile stays as it is on each machine.\n")
  }
  if (command.action === "follow") {
    const { readSyncConfig, writeSyncConfig } = await import("@mendcode/daemon/sync-config")
    const current = readSyncConfig(ctx.dataDir)
    if (!current) return ctx.fail("sync is off on this machine (mendcode sync enable REMOTE)")
    writeSyncConfig(ctx.dataDir, { ...current, follow: command.follow === true })
    const reloaded = await control({ action: "reload" })
    if (!reloaded.ok) return ctx.fail(reloaded.message)
    return ctx.result(reloaded.result, command.follow ? `The hub (${current.remote}) now follows this machine's portable configuration: checked every 10 minutes and by \`sync now\`, using the saved remote's full token. Code that runs on its own is never sent this way.\n` : "The hub no longer follows this machine's configuration.\n")
  }
  if (command.action === "enable" || command.action === "disable") {
    const { readSyncConfig, writeSyncConfig } = await import("@mendcode/daemon/sync-config")
    if (command.action === "enable") {
      const { parsePathRule } = await import("@mendcode/daemon/project-identity")
      const { readRemoteProfiles } = await import("./remote-profiles")
      if (!readRemoteProfiles(ctx.dataDir)?.remotes[command.remote!]) return ctx.fail(`no saved remote named ${command.remote} (mendcode remote list)`)
      let pathMap
      try { pathMap = (command.pathMap ?? []).map(parsePathRule) } catch (error) { return ctx.fail((error as Error).message, 64) }
      const tokenFile = path.resolve(command.tokenFile ?? path.join(ctx.dataDir, "remote", `${command.remote}.sync-token`))
      writeSyncConfig(ctx.dataDir, { remote: command.remote!, tokenFile, pathMap, memories: command.memories !== false, settings: command.settings !== false, follow: command.follow === true, look: command.look ?? [] })
    } else if (readSyncConfig(ctx.dataDir)) writeSyncConfig(ctx.dataDir, undefined)
    const reply = await control({ action: "reload" })
    if (!reply.ok) return ctx.fail(reply.message)
    return ctx.result(reply.result, command.action === "enable" ? `Sync on with ${command.remote}: sessions of ${command.remote} appear here; \`mendcode sync take ID\` continues one on this machine.\n` : "Sync off. Copies already here stay.\n")
  }
  const reply = command.action === "take" || command.action === "release" || command.action === "handoff" || command.action === "repair"
    ? await control({ action: command.action, sessionId: command.id as SessionId })
    : await control({ action: command.action })
  if (!reply.ok) return ctx.fail(reply.message)
  if (command.action === "status" || command.action === "now") return ctx.result(reply.result, statusText(reply.result))
  if (command.action === "repair") return ctx.result(reply.result, reply.result.repaired === true ? `${command.id}: the copy here was replaced by ${String(reply.result.owner)}'s; it follows ${String(reply.result.owner)} again.\n` : `${command.id}: the copy here is in step with ${String(reply.result.owner)}; nothing to repair.\n`)
  if (command.action === "hub-off") return ctx.result(reply.result, "This machine no longer serves as a hub.\n")
  return ctx.result(reply.result, `${command.id} is now written on ${String(reply.result.owner)}.\n`)
}
