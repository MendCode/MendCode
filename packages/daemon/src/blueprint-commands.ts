import { capPermission } from "@mendcode/engine-native"
import { type Blueprint, type BlueprintDocument, type Command, type ErrorCode, PermissionMode, PLAN_APPLY_DEFAULT, type SessionId } from "@mendcode/protocol"
import type { SessionActor } from "@mendcode/kernel"
import { buildMessage, listBlueprints, markBlueprint, planMessage, readBlueprint, writeBlueprint } from "./blueprint-draft"
import { blueprintKey, type OpenDraft } from "./blueprint-request"

/** What a draft's buttons and tool ask of the daemon (docs/blueprints.md). This module loads with the first of them. */
export type BlueprintDeps = {
  store: { meta: { set(key: string, value: string): void; delete(key: string): void }; sessionDirectory(sessionId: SessionId): string | undefined }
  /** The draft open in a chat; whether the feature is on; whether a chat may hold one. */
  open(sessionId: SessionId): OpenDraft | undefined
  on(): boolean
  allowed(sessionId: SessionId): boolean
  /** Whether the chat's engine can call the tool that writes the document. */
  canSave(sessionId: SessionId): boolean
  start(sessionId: SessionId, resumed?: string): Promise<void>
  setMode(sessionId: SessionId, mode: PermissionMode): Promise<void>
  permission(sessionId: SessionId): PermissionMode
  actorFor(sessionId: SessionId): SessionActor | undefined
  mask(sessionId: SessionId, text: string): string
}
/** Who pressed the button. `folder` is where a list without a chat reads; `submit` sends the button's message as theirs. */
export type BlueprintCaller = {
  folder(directory: string | undefined): string
  away: boolean
  submit(actor: SessionActor, input: { sessionId: SessionId; text: string; shown: string }): Promise<Outcome>
}
type Outcome = { ok: true; result?: Record<string, unknown> } | { ok: false; code: ErrorCode; message: string }
type BlueprintCommand = Extract<Command, { type: "blueprint.list" | "blueprint.act" }>

const refuse = (message: string, code: ErrorCode = "invalid_command"): Outcome => ({ ok: false, code, message: `[BLUEPRINT]: ${message}` })
const reason = (error: unknown, length: number) => (error instanceof Error ? error.message : String(error)).slice(0, length)

export async function saveBlueprint(deps: BlueprintDeps, sessionId: SessionId, document: BlueprintDocument): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
  const draft = deps.open(sessionId)
  const directory = deps.store.sessionDirectory(sessionId)
  if (!draft || !directory) return { ok: false, message: "the draft was closed" }
  const plain = (text: string) => deps.mask(sessionId, text)
  try {
    // The document names the chat that holds it: one it was resumed out of would write its older copy over the newer.
    const owner = draft.path ? readBlueprint(directory, draft.path)?.sessionId : undefined
    if (owner && owner !== sessionId) return { ok: false, message: "the draft was resumed in another chat; resume it here to go on with it" }
    const at = writeBlueprint({
      directory, path: draft.path, status: "draft", sessionId,
      document: { title: plain(document.title), idea: plain(document.idea), decided: document.decided.map(plain), open: document.open.map(plain), dropped: document.dropped.map((entry) => ({ what: plain(entry.what), why: plain(entry.why) })) },
    })
    if (!draft.path) deps.store.meta.set(blueprintKey(sessionId), JSON.stringify({ ...draft, path: at } satisfies OpenDraft))
    return { ok: true, text: `Saved to ${at}/idea.md. ${document.open.length ? `${document.open.length} left to decide.` : "Nothing left to decide."}` }
  } catch (error) {
    return { ok: false, message: `the draft was not saved: ${reason(error, 200)}` }
  }
}

export async function runBlueprintCommand(deps: BlueprintDeps, caller: BlueprintCaller, command: BlueprintCommand): Promise<Outcome> {
  if (command.type === "blueprint.act") return act(deps, caller, command).catch((error) => refuse(reason(error, 300)))
  const directory = command.sessionId ? deps.store.sessionDirectory(command.sessionId) : caller.folder(command.directory)
  if (!directory) return refuse("unknown session", "unknown_session")
  const draft = command.sessionId ? deps.open(command.sessionId) : undefined
  let open: Blueprint | undefined
  try { open = draft?.path ? readBlueprint(directory, draft.path) : undefined } catch { open = undefined }
  // A reply over the frame limit would be refused whole: what does not fit is left out, and the reply says so.
  let room = LIST_BYTES
  let more = false
  const fits = (entry: Blueprint) => {
    const bytes = Buffer.byteLength(JSON.stringify(entry)) + 1
    if (bytes > room) { more = true; return false }
    room -= bytes
    return true
  }
  const shown = open && fits(open) ? open : undefined
  const blueprints = command.openOnly ? undefined : listBlueprints(directory).filter(fits)
  return { ok: true, result: { enabled: deps.on(), ...(blueprints ? { blueprints } : {}), ...(draft ? { draft: { ...(shown ? { blueprint: shown } : {}) } } : {}), ...(more ? { more } : {}) } }
}

/** What the documents of one reply may take: under the protocol's 256 KiB frame, with room for the rest of it. */
const LIST_BYTES = 220 * 1024

async function act(deps: BlueprintDeps, caller: BlueprintCaller, command: Extract<Command, { type: "blueprint.act" }>): Promise<Outcome> {
  const { store } = deps
  const { sessionId, action } = command
  const directory = store.sessionDirectory(sessionId)
  const actor = deps.actorFor(sessionId)
  if (!directory || !actor) return refuse("unknown session", "unknown_session")
  const draft = deps.open(sessionId)
  if (action === "close") {
    if (!draft) return { ok: true }
    // An answer still running began read-only and stays so: the access comes back when it ends.
    if (actor.snapshot().turnId) {
      store.meta.set(blueprintKey(sessionId), JSON.stringify({ ...draft, closing: true } satisfies OpenDraft))
      return { ok: true }
    }
    const previous = PermissionMode.safeParse(draft.previous)
    await deps.setMode(sessionId, previous.success ? previous.data : "ask")
    store.meta.delete(blueprintKey(sessionId))
    return { ok: true }
  }
  if (!deps.on()) return refuse("Blueprints are off in this tier (/tier blueprints on)", "unsupported")
  if (actor.snapshot().turnId) return refuse("wait for the answer to end, or stop it", "busy")
  // Every action but closing: a review, a report-only loop or a bot's chat neither holds a draft nor is put to work from one.
  if (!deps.allowed(sessionId)) return refuse("this chat cannot hold a draft; use a chat of your own")
  const at = command.path ?? draft?.path
  if (action === "start" || action === "resume") {
    // Only writing the draft needs the tool: Plan and Build work from a document already written.
    if (!deps.canSave(sessionId)) return refuse("this chat's engine cannot save a draft without MendCode's tools; turn them on with /tier harness_tools on", "unsupported")
    if (action === "start") {
      if (!draft) await deps.start(sessionId)
      return { ok: true }
    }
    const found = at ? readBlueprint(directory, at) : undefined
    if (!found) return refuse("this draft is no longer in the project")
    if (draft?.path === found.path && found.sessionId === sessionId) return { ok: true }
    markBlueprint({ directory, path: found.path, status: "draft", sessionId })
    // Another draft was open here: this one takes its place, and the chat still goes back to the mode it had before the first.
    if (draft) store.meta.set(blueprintKey(sessionId), JSON.stringify({ previous: draft.previous, path: found.path, resumed: true } satisfies OpenDraft))
    else await deps.start(sessionId, found.path)
    return { ok: true }
  }
  const found = at ? readBlueprint(directory, at) : undefined
  if (!found) return refuse("there is no draft to work from yet")
  // As with saving: not from a chat the draft was taken from, nor over one that still has it open.
  const owner = found.sessionId as SessionId | undefined
  if (owner && owner !== sessionId && (draft?.path === found.path || deps.open(owner)?.path === found.path)) return refuse("another chat holds this draft; resume it here first")
  if (found.open.length) return refuse(`${found.open.length} left to decide first`)
  const previous = PermissionMode.safeParse(draft?.previous ?? deps.permission(sessionId))
  const chosen = command.permission ?? (previous.success && previous.data !== "plan" ? previous.data : PLAN_APPLY_DEFAULT)
  const before = deps.permission(sessionId)
  markBlueprint({ directory, path: found.path, status: action === "plan" ? "planned" : "building", sessionId })
  // The draft ends only with the request accepted: anything that fails before puts the chat and the document back as they were.
  const undo = async () => {
    await deps.setMode(sessionId, before)
    if (draft) store.meta.set(blueprintKey(sessionId), JSON.stringify(draft))
    markBlueprint({ directory, path: found.path, status: found.status, sessionId: found.sessionId })
  }
  let sent: Outcome
  try {
    store.meta.delete(blueprintKey(sessionId))
    // A prompt from another machine never raises what a chat may do here (as for a reviewed plan).
    await deps.setMode(sessionId, action === "plan" ? "plan" : caller.away ? capPermission(chosen, "ask") : chosen)
    sent = await caller.submit(actor, action === "plan"
      ? { sessionId, text: planMessage(found.path), shown: `Make a plan: ${found.title}` }
      : { sessionId, text: buildMessage(found.path), shown: `Build: ${found.title}` })
  } catch (error) {
    await undo()
    throw error
  }
  if (!sent.ok) await undo()
  return sent
}
