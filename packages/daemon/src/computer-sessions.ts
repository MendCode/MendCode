import { randomUUID } from "node:crypto"
import { z } from "zod"
import { ComputerSessionInput, ComputerObserveInput, ComputerCodeInput, ComputerNode, ComputerActionInput, type ComputerObservedWindow, type ComputerTarget, type ComputerObservation, type ComputerObserveReport, type ComputerSessionReport, type SessionId } from "@mendcode/protocol"
import { fail, type ComputerActivation, type ToolResult } from "@mendcode/tools"
import { NotDelivered, defaultRung, type Rung, type BatchOutcome, type ComputerAccessibility, type SemanticAction } from "./computer-accessibility"
import { withNext } from "./computer-advice"
import { runComputerProgram } from "./computer-program"
import { POOR_TREE_HINT, poorObservation } from "./computer-hints"
import { renderTree, shownMap, treeChanges, type Shown } from "./computer-tree"

type Audit = { action: string; revision: number; nodeID: string; result: "dispatched" | "failed" | "unknown"; at: number }
type State = { id: string; sessionId: SessionId; sourceId: string; target: ComputerTarget; mode: "observe" | "control"; createdAt: number; expiresAt: number; lastActiveAt: number; revision: number; stopped: boolean; busy: boolean; program: boolean; abort: AbortController; observation?: ComputerObservation | undefined; audit: Audit[]; shown?: Shown | undefined }
/** No window of the app has focus: what the model can do from the application scope. */
export const APP_SCOPE_HINT = "No window of this app has focus (a menu-bar app, or its windows are closed or minimized): this is the app with its windows, menu bar and status items. In computer_code: tools.selectWindow({nodeID}) restores and selects a listed window; tools.reopen({}) asks the app to show its window, as a click on its Dock icon does; press a menu item (File > New Window) or a status item (it opens its menu; observe again); key goes to the app itself."
const NO_EFFECT = "No change was seen in the app after the action: it may not have happened, or it changed something outside this window (a menu, another window). Observe (or tools.windows) and check before repeating it."
/** How old an observation an action may use: every node is re-checked against the live app right before the action, so this only bounds how long a model may think. */
export const OBSERVATION_MAX_AGE_MS = 120_000
/** A session with no call for this long ends and releases its app; longer than an observation lives, so an old observation is refused as stale, not as an ended session. */
export const SESSION_IDLE_MS = 180_000
const same = (a: ComputerTarget, b: ComputerTarget) => a.pid === b.pid && a.bundleID === b.bundleID
const MUTATIONS = ["press", "setValue", "click", "typeText", "key", "scroll", "drag"] as const
const mutations = new Set<string>(MUTATIONS)
/** Actions that land on a screen position, so they depend on the window's size and display. */
const POINTER = new Set<string>(["click", "drag", "scroll"])
const fields: Record<string, string[]> = { press: [], setValue: ["value"], click: ["button", "count"], typeText: ["value"], key: ["key", "modifiers"], scroll: ["direction", "amount"], drag: ["toNodeID"] }
/** A batch: up to 16 steps, each an action name and that action's fields, all on the observation `revision` names. */
/**
 * Numbers a model may overshoot are brought into their range instead of failing the whole program: a wait longer than allowed
 * waits the longest allowed, a scroll past 1000 pixels scrolls 1000. The limits themselves do not change.
 */
const RANGES: Record<string, [number, number]> = { timeoutMs: [0, 10000], amount: [1, 1000], count: [1, 2] }
export function withinRange(args: unknown): unknown {
  if (!args || typeof args !== "object" || Array.isArray(args)) return args
  const record = { ...(args as Record<string, unknown>) }
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    const value = record[key]
    if (typeof value === "number" && Number.isFinite(value)) record[key] = Math.min(max, Math.max(min, Math.round(value)))
  }
  if (Array.isArray(record.steps)) record.steps = record.steps.map(withinRange)
  return record
}
const OBSERVE_ONLY = "This ComputerSession is observe-only: start a new one with mode \"control\" on the same app to press, type or click"
/**
 * The one running app whose name, or the last part of its bundle ID, starts like the name asked for (five letters or more in
 * common, ignoring case and accents): the user's language may name the app differently from the system, "Calculadora" for Calculator.
 */
export function alike<T extends { appName: string; bundleID: string }>(apps: T[], wanted: string): T | undefined {
  const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
  const asked = plain(wanted)
  const shared = (a: string, b: string) => { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n++; return n }
  const matches = apps.filter((app) => [app.appName, app.bundleID.split(".").at(-1) ?? ""].some((name) => shared(plain(name), asked) >= Math.min(5, asked.length)))
  return matches.length === 1 ? matches[0] : undefined
}
/** A validation failure in words a model can act on: the operation, the field and what it must be. */
export function readableIssue(name: string, error: unknown): unknown {
  if (!(error instanceof z.ZodError)) return error
  return new Error(`${name}: ${error.issues.map((issue) => `${issue.path.length ? issue.path.join(".") : "arguments"}: ${issue.message}`).join("; ")}`)
}
const BatchInput = z.strictObject({ revision: z.number().int().positive(), steps: z.array(z.object({ action: z.enum(MUTATIONS) }).catchall(z.unknown())).min(1).max(16) })
/** The helper's request line is bounded at 128 KiB; a batch leaves room for its envelope. */
const BATCH_BYTES = 120_000
/** Delivery and retry per outcome, in agent-desktop's terms: only what never reached the app is safe to send again. */
const DISPOSITION = {
  dispatched: { delivery: "delivered_unverified", retry: "unsafe" },
  failed: { delivery: "not_delivered", retry: "safe" },
  unknown: { delivery: "unknown", retry: "unsafe" },
  not_started: { delivery: "not_delivered", retry: "safe" },
} as const
/** Whether a failed action's input may have reached the app: only after dispatch began, and not when the helper refused it first. */
const delivered = (error: unknown, dispatched: boolean) => dispatched && !(error instanceof NotDelivered)
/** Every failed action says whether repeating it is safe, so a program never has to guess from the message. */
function disposed(error: unknown, maybeDelivered: boolean) {
  const message = error instanceof Error ? error.message : "Computer action failed"
  return new Error(`${withNext(message, maybeDelivered ? `${message} delivery unknown` : message)} (${maybeDelivered ? "delivery unknown: the input may have reached the app; observe and check before repeating it" : "not delivered: nothing reached the app; observe again before retrying"})`)
}

/**
 * Browsers the MendCode extension works in. Computer Use does not drive them: reading their pages switches the whole browser into
 * its assistive accessibility mode, which slows every tab, while the extension works in background tabs at no such cost.
 */
export const CHROMIUM_BROWSERS = new Set([
  "com.google.Chrome", "com.google.Chrome.beta", "com.google.Chrome.dev", "com.google.Chrome.canary",
  "com.brave.Browser", "com.brave.Browser.beta", "com.brave.Browser.nightly",
  "com.microsoft.edgemac", "com.microsoft.edgemac.Beta", "com.microsoft.edgemac.Dev", "com.microsoft.edgemac.Canary",
  "company.thebrowser.Browser", "org.chromium.Chromium",
])
export function browserRedirect(app: string) {
  return `${app} is a web browser: Computer Use does not drive browsers (reading their pages slows the whole browser). Use the MendCode browser extension instead. If your tools include user_browser, call it with action "status", and "install" if it is not installed. Otherwise tell the user, in plain words: it is on in the full tier, and elsewhere /tier browser_extension on turns it on; then you install it and they load it once in the browser's extensions page (Developer mode, Load unpacked). Nothing was opened or approved.`
}

/** Authority and live snapshots are memory-only; transcripts cannot resume them. */
export function createComputerSessions(os: ComputerAccessibility, now: () => number, available: (id: SessionId, signal: AbortSignal) => void, stopping: AbortSignal, consumed: (id: string) => void) {
  const captures = new Map<string, { sessionId: SessionId; target: ComputerTarget; at: number }>()
  const sessions = new Map<string, State>()
  let actionInFlight = false, capturing = 0, starting = 0
  const trim = <T>(map: Map<string, T>) => { while (map.size >= 64) map.delete(map.keys().next().value!) }
  const clear = (state: State) => {
    state.stopped = true; state.observation = undefined; state.abort.abort()
    // The broker keeps window handles per application: releasing them under another live session of the same app ends that session too.
    if (![...sessions.values()].some((other) => other !== state && !other.stopped && now() < other.expiresAt && now() - other.lastActiveAt < SESSION_IDLE_MS && other.target.pid === state.target.pid)) os.release?.(state.target)
  }
  let sweepTimer: ReturnType<typeof setTimeout> | undefined
  /**
   * Ends sessions that expired or went idle with no further call. Their release turns off what observing a web app switched on
   * (Chromium's and Electron's accessibility mode, which slows that app for as long as it stays on). One timer, only while a session lives.
   */
  function sweep() {
    if (sweepTimer) clearTimeout(sweepTimer)
    sweepTimer = undefined
    if (stopping.aborted) return
    const ends = (state: State) => Math.min(state.expiresAt, state.lastActiveAt + SESSION_IDLE_MS)
    const live = [...sessions.values()].filter((state) => !state.stopped)
    if (!live.length) return
    // The helper's release drops every semantic reference and the app's window handles, so it waits until nothing else could hold
    // one: no other live or running session, no start or capture under way, no capture young enough to start from.
    const holding = live.filter((state) => now() < ends(state) || state.busy || state.program)
    const quiet = !holding.length && !actionInFlight && !starting && !capturing && ![...captures.values()].some((capture) => now() - capture.at <= 30000)
    if (quiet) { for (const state of live) clear(state); return }
    const next = holding.length ? Math.min(...holding.map(ends)) : now()
    sweepTimer = setTimeout(sweep, Math.max(1000, next - now() + 50))
    sweepTimer.unref?.()
  }
  function bootstrap(id: string, sessionId: SessionId) {
    const capture = captures.get(id)
    if (!capture || capture.sessionId !== sessionId || now() < capture.at || now() - capture.at > 30000) throw new Error("Bootstrap capture is missing, stale, or belongs to another session")
    return capture
  }
  function active(id: string, sessionId: SessionId, signal: AbortSignal) {
    available(sessionId, signal)
    const state = sessions.get(id)
    if (!state || state.sessionId !== sessionId) throw new Error("ComputerSession was not found in this session")
    if (state.stopped || now() < state.createdAt || now() >= state.expiresAt || now() - state.lastActiveAt >= SESSION_IDLE_MS) { clear(state); throw new Error("ComputerSession expired or stopped; start a new session") }
    return state
  }
  /** The session stays bound to its approved process and bundle ID wherever the user is working. `needsFront` names an action that also needs the app in front: it is refused, without ending the session, while another app is. */
  async function target(state: State, signal: AbortSignal, needsFront?: string) {
    const current = await os.identify(state.target, signal)
    if (!current || !same(state.target, current)) { clear(state); throw new Error("Computer target changed; no action was performed. Start a new session") }
    active(state.id, state.sessionId, signal)
    // Refresh labels after navigation without silently switching the selected window.
    if (!state.target.windowID || state.target.windowID === current.windowID) state.target = { ...state.target, ...current }
    if (needsFront && !same(state.target, await os.foreground(signal))) throw new Error(`${needsFront} needs ${state.target.appName || "the app"} in front and another app is in front; no input was sent. observe, press and setValue work while it is in the background. Use them, or ask the user to bring the app forward`)
  }
  async function inputLease<T>(signal: AbortSignal, action: () => Promise<T>): Promise<T> {
    if (actionInFlight || capturing) throw new Error("Another ComputerSession operation is running")
    actionInFlight = true
    try { signal.throwIfAborted(); return await action() } finally { actionInFlight = false }
  }
  /**
   * An app that has just been opened may show its window before any control: right after the session starts, an observation with
   * no actionable node is retried for up to two seconds instead of handing the model an empty screen to wait on.
   */
  async function observeReady(id: string, sessionId: SessionId, signal: AbortSignal): Promise<ComputerObservation> {
    const started = sessions.get(id)?.createdAt ?? 0, until = Date.now() + 2000
    let observation = await observe(id, sessionId, signal)
    while (now() - started < 5000 && Date.now() < until && !observation.nodes.some((node) => node.actions.length > 0 && !node.secure)) {
      await Bun.sleep(150)
      signal.throwIfAborted()
      observation = await observe(id, sessionId, signal)
    }
    return observation
  }
  async function observe(id: string, sessionId: SessionId, signal: AbortSignal): Promise<ComputerObservation> {
    const state = active(id, sessionId, signal)
    signal = AbortSignal.any([signal, state.abort.signal])
    if (state.busy || actionInFlight || capturing) throw new Error("Another ComputerSession operation is running")
    state.busy = true
    try {
      await target(state, signal)
      const result = await os.observe(state.target, signal)
      await target(state, signal)
      const nodes: ComputerObservation["nodes"] = []
      let bytes = 0, truncated = result.truncated
      const ids = new Set<string>()
      for (const raw of result.nodes) {
        const node = ComputerNode.parse(raw)
        if (ids.has(node.id)) throw new Error("Accessibility snapshot has duplicate node IDs")
        ids.add(node.id)
        if (node.secure || node.role === "AXSecureTextField" || node.states.includes("secure")) { node.secure = true; node.name = ""; delete node.value; node.actions = [] }
        bytes += Buffer.byteLength(JSON.stringify(node))
        if (nodes.length >= 500 || bytes > 60000) { truncated = true; break }
        nodes.push(node)
      }
      state.revision++
      state.lastActiveAt = now()
      const root = nodes[0]
      const window = result.scope !== "app" && root?.role === "AXWindow" && root.bounds ? { x: root.bounds.x, y: root.bounds.y, width: root.bounds.width, height: root.bounds.height, ...(result.scale ? { scale: result.scale } : {}), ...(result.windowNumber ? { number: result.windowNumber } : {}) } : undefined
      state.observation = { revision: state.revision, target: state.target, nodes, truncated, observedAt: now(), ...(result.scope === "app" ? { scope: "app" as const } : {}), ...(window ? { window } : {}) }
      return structuredClone(state.observation)
    } catch (error) { state.observation = undefined; throw error }
    finally { state.busy = false }
  }
  /** The action's own fields, checked before anything else. */
  function parsed(raw: unknown, action: SemanticAction["action"]) {
    const checked = ComputerActionInput.safeParse(raw)
    if (!checked.success) throw readableIssue(action, checked.error)
    const input = checked.data
    for (const key of Object.keys(input)) if (!["revision", "nodeID", ...fields[action]!].includes(key)) throw new Error(`Unexpected ${key} for ${action}`)
    if ((action === "setValue" || action === "typeText") && typeof input.value !== "string" || action === "key" && !input.key || action === "drag" && !input.toNodeID) throw new Error("Invalid native action input")
    return input
  }
  /** How the input reached the app, so a program can see that the least disruptive way was used and anything else is explicit. */
  const rungFacts = (method: Rung) => ({ method, disruption: method === "accessibility" ? "none" : method === "system_input" ? "real_input_to_the_app_in_front" : "event_to_app" } as const)
  const front = (signal: AbortSignal) => os.foreground(signal).catch(() => undefined)
  /** Whether the app in front differs after an action from before it: input posted to one app can still bring up another's window. */
  function foregroundFacts(before: ComputerTarget | undefined, after: ComputerTarget | undefined) {
    if (!before || !after) return {}
    const changed = !same(before, after)
    return { foregroundChanged: changed, ...(changed ? { foreground: after.appName || after.bundleID } : {}) }
  }
  /** The session's window as the app lists it now: its own handle, else the focused one, else the only one. */
  async function liveWindow(state: State, signal: AbortSignal) {
    if (!os.windows) return undefined
    const live = await os.windows(state.target, signal)
    return live.find((one) => one.id === state.target.windowID) ?? live.find((one) => one.focused) ?? (live.length === 1 ? live[0] : undefined)
  }
  /**
   * A click, drag or scroll resolves against the live window, not the observation: every helper reads the node's current bounds and
   * hit-tests its centre right before the event, so a window that moved, was resized or went to a display with another scale since the
   * observation still gets the action on the node where it is now. What changed is reported (`windowChanged`), so the model knows the
   * positions it saw are old. Only a window that is minimized now has no node on screen: nothing is sent and the error says to restore it.
   */
  async function windowFacts(state: State, seen: ComputerObservedWindow | undefined, steps: SemanticAction[], signal: AbortSignal): Promise<{ windowChanged?: "moved" | "resized" | "rescaled" }> {
    if (!seen || !steps.some((step) => POINTER.has(step.action))) return {}
    const window = await liveWindow(state, signal)
    if (window?.minimized) throw new NotDelivered("WINDOW_CHANGED: the window was minimized after it was observed, so its nodes are not on screen; nothing was sent")
    if (!window?.bounds) return {}
    if (seen.scale !== undefined && window.scale !== undefined && seen.scale !== window.scale) return { windowChanged: "rescaled" }
    if (Math.abs(window.bounds.width - seen.width) > 1 || Math.abs(window.bounds.height - seen.height) > 1) return { windowChanged: "resized" }
    if (seen.x !== undefined && seen.y !== undefined && (Math.abs(window.bounds.x - seen.x) > 1 || Math.abs(window.bounds.y - seen.y) > 1)) return { windowChanged: "moved" }
    return {}
  }
  /** The action against the session's current observation: its revision and age, and a node there that offers it. */
  function located(state: State, input: ComputerActionInput, action: SemanticAction["action"]): SemanticAction {
    const observation = state.observation
    if (!observation || observation.revision !== input.revision || state.revision !== input.revision || now() - observation.observedAt > OBSERVATION_MAX_AGE_MS) throw new Error("Semantic observation is stale; observe again before acting")
    const node = observation.nodes.find((node) => node.id === input.nodeID)
    if (!node) throw new Error("Semantic node does not belong to the current observation")
    if (node.secure) throw new Error("Secure fields cannot be controlled")
    if (!node.actions.includes(action)) throw new Error(`Node does not support ${action}`)
    if (input.toNodeID) {
      const destination = observation.nodes.find((node) => node.id === input.toNodeID)
      if (!destination || destination.secure || !destination.actions.includes("drag")) throw new Error("Drag destination is not an actionable non-secure node in this observation")
    }
    return { ...input, action, role: node.role }
  }
  async function act(id: string, sessionId: SessionId, raw: unknown, action: SemanticAction["action"], signal: AbortSignal) {
    let dispatched = false
    try {
      const input = parsed(raw, action)
      const state = active(id, sessionId, signal)
      signal = AbortSignal.any([signal, state.abort.signal])
      if (state.mode !== "control") throw new Error(OBSERVE_ONLY)
      if (state.busy || actionInFlight || capturing) throw new Error("Another ComputerSession operation is running")
      const seen = state.observation?.window
      const semantic = located(state, input, action)
      // Every action reaches the bound app where it is: AXPress and AXSetValue go to the element, keys, text, pointer events and drags
      // are posted to its process (the helper checks the point against that app's own window, not what is on top of the screen).
      state.busy = true
      state.observation = undefined
      state.revision++
      try {
        return await inputLease(signal, async () => {
          await target(state, signal)
          const moved = await windowFacts(state, seen, [semantic], signal)
          const before = await front(signal)
          let method: Rung | undefined
          await os.indicator(signal, async () => { await target(state, signal); dispatched = true; method = (await os.action(state.target, semantic, signal))?.method })
          const after = await front(signal)
          active(id, sessionId, signal)
          state.lastActiveAt = now()
          state.audit.push({ action, revision: input.revision, nodeID: input.nodeID, result: "dispatched", at: now() })
          return { ok: true, revision: state.revision, action, nodeID: input.nodeID, outcome: "dispatched", sent: true, ...rungFacts(method ?? defaultRung(action)), ...foregroundFacts(before, after), ...moved, ...DISPOSITION.dispatched, verified: false, next: "Observe again and check the intended postcondition; dispatch is not proof of success." }
        })
      } catch (error) { state.audit.push({ action, revision: input.revision, nodeID: input.nodeID, result: delivered(error, dispatched) ? "unknown" : "failed", at: now() }); throw error }
      finally { state.busy = false; state.audit = state.audit.slice(-64) }
    } catch (error) { throw disposed(error, delivered(error, dispatched)) }
  }
  /** Runs the steps one by one for a backend without native batches, stopping at the first failure. */
  async function oneByOne(target: ComputerTarget, steps: SemanticAction[], signal: AbortSignal) {
    const outcomes: BatchOutcome[] = []
    for (const [index, step] of steps.entries()) {
      let method: Rung | undefined
      try { method = (await os.action(target, step, signal))?.method } catch (error) {
        outcomes.push({ index, outcome: error instanceof NotDelivered ? "failed" : "unknown", error: error instanceof Error ? error.message : "Computer action failed" })
        break
      }
      outcomes.push({ index, outcome: "dispatched", method })
    }
    return outcomes
  }
  /**
   * Several actions on one observation in one call, as agent-desktop batches commands on refs from one snapshot. Every step is
   * checked against the observation before the first is sent (a bad step refuses the whole batch with nothing sent), the observation
   * is consumed once, the cursor and indicator stay up across the steps, and the helper re-resolves each node right before its step.
   * The first step that fails stops the batch: the report says, per step, what was sent and whether it may be retried.
   */
  async function batch(id: string, sessionId: SessionId, raw: unknown, signal: AbortSignal) {
    let dispatched = false
    try {
      const checked = BatchInput.safeParse(raw)
      if (!checked.success) throw readableIssue("batch", checked.error)
      const request = checked.data
      const fieldsOf = request.steps.map(({ action, ...rest }) => ({ action, input: parsed({ ...rest, revision: request.revision }, action) }))
      const state = active(id, sessionId, signal)
      signal = AbortSignal.any([signal, state.abort.signal])
      if (state.mode !== "control") throw new Error(OBSERVE_ONLY)
      if (state.busy || actionInFlight || capturing) throw new Error("Another ComputerSession operation is running")
      const seen = state.observation?.window
      const steps = fieldsOf.map((step) => located(state, step.input, step.action))
      if (Buffer.byteLength(JSON.stringify(steps)) > BATCH_BYTES) throw new Error("Batch input exceeds 120 KB; send long text in its own typeText or setValue")
      state.busy = true
      state.observation = undefined
      state.revision++
      const outcomes: (BatchOutcome | undefined)[] = steps.map(() => undefined)
      let before: ComputerTarget | undefined, after: ComputerTarget | undefined, moved: Awaited<ReturnType<typeof windowFacts>> = {}
      const audit =(result: (index: number) => Audit["result"] | undefined) => {
        steps.forEach((step, index) => { const value = result(index); if (value) state.audit.push({ action: step.action, revision: request.revision, nodeID: step.nodeID, result: value, at: now() }) })
        state.audit = state.audit.slice(-64)
      }
      try {
        await inputLease(signal, async () => {
          await target(state, signal)
          moved = await windowFacts(state, seen, steps, signal)
          before = await front(signal)
          await os.indicator(signal, async () => {
            await target(state, signal)
            dispatched = true
            const reported = os.batch ? await os.batch(state.target, steps, signal) : await oneByOne(state.target, steps, signal)
            // Reported in order and stopping at the first failure: anything else cannot say which steps ran.
            if (reported.length > steps.length || reported.some((outcome, index) => outcome.index !== index || outcome.outcome !== "dispatched" && index !== reported.length - 1)) throw new Error("The native batch report does not match its steps")
            for (const outcome of reported) outcomes[outcome.index] = outcome
          })
          after = await front(signal)
        })
      } catch (error) {
        // Refused before its first step, nothing was sent; broken off after it, any step not reported may have run.
        const refused = delivered(error, dispatched) ? undefined : "failed"
        audit((index) => outcomes[index]?.outcome ?? refused ?? "unknown")
        throw error
      } finally { state.busy = false }
      audit((index) => outcomes[index]?.outcome)
      active(id, sessionId, signal)
      state.lastActiveAt = now()
      const results = steps.map((step, index) => {
        const outcome = outcomes[index]?.outcome ?? "not_started", error = outcomes[index]?.error
        return { index, action: step.action, nodeID: step.nodeID, outcome, ...(outcome === "dispatched" ? rungFacts(outcomes[index]?.method ?? defaultRung(step.action)) : {}), ...DISPOSITION[outcome], ...(error ? { error: error.slice(0, 512) } : {}) }
      })
      const stopped = results.findIndex((result) => result.outcome !== "dispatched")
      return { ok: stopped < 0, revision: state.revision, sent: results.some((result) => result.outcome === "dispatched"), ...foregroundFacts(before, after), ...moved, steps: results, ...(stopped >= 0 ? { stopped: { index: stopped, reason: "step_failed" } } : {}), verified: false, next: "Observe again and check the intended postconditions; dispatch is not proof of success." }
    } catch (error) { throw disposed(error, delivered(error, dispatched)) }
  }
  /**
   * A window of the app becomes the session's: a handle from `windows`, or a window node of the current observation (the application
   * scope lists them). A minimized window is restored. It works while the app is in the background; the window is raised only while
   * the app is in front. The report says whether the window took the app's focus.
   */
  async function selectWindow(id: string, sessionId: SessionId, raw: unknown, signal: AbortSignal) {
    const input = z.union([z.strictObject({ windowID: z.string().min(1).max(128) }), z.strictObject({ nodeID: ComputerNode.shape.id })]).parse(raw)
    const state = active(id, sessionId, signal)
    signal = AbortSignal.any([signal, state.abort.signal])
    if (state.mode !== "control") throw new Error("Window selection requires control mode")
    if (!os.selectWindow || state.busy) throw new Error("Window selection is unavailable or busy")
    if ("nodeID" in input && state.observation?.nodes.find((node) => node.id === input.nodeID)?.role !== "AXWindow") throw new Error("selectWindow: nodeID must be a window (role AXWindow) of the current observation; observe again, or use windowID from tools.windows({})")
    state.busy = true; state.observation = undefined; state.revision++
    let report: { focused: boolean; restored: boolean; minimized: boolean } | undefined
    try {
      await inputLease(signal, async () => {
        await target(state, signal)
        await os.indicator(signal, async () => {
          const { report: native, ...selected } = await os.selectWindow!(state.target, "windowID" in input ? input.windowID : { nodeID: input.nodeID }, signal)
          if (!same(selected, state.target)) { clear(state); throw new Error("Window selection changed the application") }
          active(id, sessionId, signal)
          state.target = selected
          report = native
        })
      })
      state.lastActiveAt = now()
      const verified = report ? report.focused && !report.minimized : true
      return { target: state.target, revision: state.revision, verified, ...(report ? { focused: report.focused, restored: report.restored } : {}), next: verified ? "Observe the selected window before acting." : "The window did not take the app's focus: observe; if it reads as another window, bring the app forward or select again." }
    } finally { state.busy = false }
  }
  /** Asks the app to show its window, as a click on its Dock icon does, without activating it; the session follows the window that opens. */
  async function reopen(id: string, sessionId: SessionId, raw: unknown, signal: AbortSignal) {
    z.strictObject({}).parse(raw ?? {})
    const state = active(id, sessionId, signal)
    signal = AbortSignal.any([signal, state.abort.signal])
    if (state.mode !== "control") throw new Error(OBSERVE_ONLY)
    if (!os.reopen || state.busy) throw new Error("Reopening is unavailable or busy")
    state.busy = true; state.observation = undefined; state.revision++
    let opened = false
    try {
      await inputLease(signal, async () => {
        await target(state, signal)
        await os.indicator(signal, async () => {
          const result = await os.reopen!(state.target, signal)
          if (!same(result.target, state.target)) { clear(state); throw new Error("Reopening changed the application") }
          active(id, sessionId, signal)
          const { windowID: _old, windowName: _name, ...app } = state.target
          state.target = { ...app, ...result.target }
          opened = result.opened
        })
      })
      state.lastActiveAt = now()
      return { target: state.target, revision: state.revision, opened, verified: opened, next: opened ? "Observe the window that opened before acting." : "No new window was seen: observe; the app may show it later, or open one from its menu bar (File > New Window)." }
    } finally { state.busy = false }
  }
  const result = (title: string, data: unknown, meta: ToolResult["meta"] = {}): ToolResult => ({ title, output: JSON.stringify(data), truncated: false, isError: false, meta })
  async function guarded(title: string, action: () => Promise<ToolResult>): Promise<ToolResult> {
    try { return await action() } catch (error) { return fail({ title, message: withNext(error instanceof Error ? error.message : "Computer operation failed") }) }
  }
  return {
    inputLease,
    captureSafe() { if (actionInFlight) throw new Error("Computer capture is blocked while the action indicator is active") },
    beginCapture() { if (actionInFlight) throw new Error("Computer capture is blocked while the action indicator is active"); capturing++ },
    endCapture() { capturing = Math.max(0, capturing - 1) },
    register(id: string, sessionId: SessionId, target: ComputerTarget, at: number) { trim(captures); captures.set(id, { sessionId, target, at }) },
    consume(id: string) { captures.delete(id) },
    /** The window the last observation of a session showed, for a screenshot of just that window, and whether its tree was poor. */
    observedWindow(id: string, sessionId: SessionId) {
      const state = sessions.get(id), root = state?.sessionId === sessionId ? state.observation?.nodes[0] : undefined
      if (!state?.observation || !root) return
      return { bounds: root.role === "AXWindow" ? root.bounds : undefined, number: state.observation.window?.number, poor: state.observation.scope !== "app" && poorObservation(state.observation.nodes) }
    },
    /** The bounds of the session's window now, read again right before a capture of it: a window that moved is captured where it is. */
    async liveWindowBounds(id: string, sessionId: SessionId, signal: AbortSignal) {
      const state = sessions.get(id)
      if (!state || state.sessionId !== sessionId || state.stopped) return undefined
      return (await liveWindow(state, signal).catch(() => undefined))?.bounds
    },
    port(sessionId: SessionId) {
      return {
        session(raw: ComputerSessionInput, abort: AbortSignal, activation?: ComputerActivation) {
          const signal = AbortSignal.any([abort, stopping])
          return guarded("MendCode Computer", async () => {
            available(sessionId, signal)
            const input = ComputerSessionInput.parse(raw)
            if (input.action === "apps") {
              if (!os.apps) throw new Error("Application discovery is unavailable")
              return result("Computer applications", { computerSessionID: "", stopped: true, target: null, mode: null, apps: await os.apps(signal) } satisfies ComputerSessionReport)
            }
            if (input.action === "stop") {
              const state = sessions.get(input.computerSessionID)
              if (state && state.sessionId !== sessionId) throw new Error("ComputerSession was not found in this session")
              if (state) clear(state)
              return result("MendCode Computer", { computerSessionID: input.computerSessionID, stopped: true, target: null, mode: null } satisfies ComputerSessionReport)
            }
            if (!activation || activation.synthetic || !activation.sourceId || !activation.text.trim()) throw new Error("Computer Use requires the current real user request; synthetic or detached activation is blocked")
            starting++
            try {
            if (input.appName !== undefined) {
              // An app named as the user names it: the running app with that name, exact first, then ignoring case.
              if (!os.apps) throw new Error("Application discovery is unavailable")
              const apps = await os.apps(signal), wanted = input.appName.trim()
              const app = apps.find((one) => one.appName === wanted) ?? apps.find((one) => one.appName.toLowerCase() === wanted.toLowerCase()) ?? alike(apps, wanted)
              if (!app) throw new Error(`No running app is named "${wanted}"; running: ${apps.map((one) => JSON.stringify(one.appName)).slice(0, 40).join(", ")}. For an app that is not running, start with its bundleID (it opens in the background).`)
              input.bundleID = app.bundleID
            }
            const capture = input.bootstrapCaptureID ? bootstrap(input.bootstrapCaptureID, sessionId) : undefined
            let selected = capture?.target
            if (capture) {
              // The capture proved this process was in front when it was taken; the user may have moved on since, and the same process and bundle ID stay the authority.
              if (!await os.identify(capture.target, signal)) throw new Error("Computer target changed; start from a fresh capture")
            } else {
              if (!os.resolve || !os.activate || !input.bundleID) throw new Error("Explicit application targeting is unavailable")
              selected = await os.resolve(input.bundleID, signal)
              if (selected.bundleID !== input.bundleID) throw new Error("Application identity did not match")
            }
            if (selected && CHROMIUM_BROWSERS.has(selected.bundleID)) throw new Error(browserRedirect(selected.appName || "This browser"))
            if (!selected || !await activation.approve(structuredClone(selected), input.mode)) throw new Error("Computer activation denied")
            available(sessionId, signal)
            if (capture) {
              if (bootstrap(input.bootstrapCaptureID!, sessionId) !== capture) throw new Error("Bootstrap capture was consumed")
              if (!await os.identify(capture.target, signal)) throw new Error("Computer target changed during approval")
              available(sessionId, signal)
              bootstrap(input.bootstrapCaptureID!, sessionId)
              captures.delete(input.bootstrapCaptureID!); consumed(input.bootstrapCaptureID!)
            } else {
              const approved = selected
              const bind = async () => {
                available(sessionId, signal)
                selected = await os.activate!(approved, signal)
                if (selected.bundleID !== approved.bundleID || approved.pid > 0 && selected.pid !== approved.pid) throw new Error("Approved application identity changed")
                available(sessionId, signal)
              }
              // Only looking at an app that already runs sends nothing: no input to hold and no indicator, which a Wayland session cannot show.
              if (input.mode === "observe" && approved.pid > 0) await bind()
              else await inputLease(signal, () => os.indicator(signal, bind))
            }
            const at = now(), id = randomUUID()
            const state: State = { id, sessionId, sourceId: activation.sourceId, target: selected, mode: input.mode, createdAt: at, expiresAt: at + 600000, lastActiveAt: at, revision: 0, stopped: false, busy: false, program: false, abort: new AbortController(), audit: [] }
            while (sessions.size >= 64) { const oldest = sessions.keys().next().value!; clear(sessions.get(oldest)!); sessions.delete(oldest) }
            sessions.set(id, state)
            return result("MendCode Computer", { computerSessionID: id, stopped: false, target: state.target, mode: state.mode, expiresAt: state.expiresAt, idleExpirySeconds: SESSION_IDLE_MS / 1000 } satisfies ComputerSessionReport, { computerSessionID: id })
            } finally { starting--; sweep() }
          })
        },
        observe(raw: ComputerObserveInput, abort: AbortSignal) {
          const signal = AbortSignal.any([abort, stopping])
          return guarded("Computer semantic observation", async () => {
            const input = ComputerObserveInput.parse(raw)
            const observation = await observeReady(input.computerSessionID, sessionId, signal)
            const state = sessions.get(input.computerSessionID)!
            // Text first, and only what changed since the model's last look: an unchanged window costs a line, not its whole tree.
            const current = shownMap(observation.nodes)
            const delta = !input.full && state.shown ? treeChanges(state.shown, current) : undefined
            state.shown = current
            const hint = observation.scope === "app" ? APP_SCOPE_HINT : poorObservation(observation.nodes) ? POOR_TREE_HINT : undefined
            const report: ComputerObserveReport = {
              revision: observation.revision, target: observation.target, ...(observation.scope ? { scope: observation.scope } : {}), truncated: observation.truncated, observedAt: observation.observedAt, nodeCount: observation.nodes.length,
              ...(delta ?? { tree: renderTree(observation.nodes) }),
              ...(hint ? { hint } : {}),
              ...(observation.window?.number ? { windowNumber: observation.window.number } : {}),
              ...(input.screenshot ? { screenshotFallback: observation.window?.number ? `Call computer_capture with windowID ${observation.window.number} for just this window, wherever it is and also behind other windows; preview pixels are not control coordinates.` : "Call computer_capture for visual evidence: no arguments for the main display, or region set to the window's bounds (the @x,y wxh of the first line); windowID there is the system's window number, not this session's handle; preview pixels are not control coordinates." } : {}),
            }
            return result("Computer semantic observation", report, { computerSessionID: input.computerSessionID, revision: observation.revision, nodeCount: observation.nodes.length, truncated: observation.truncated })
          })
        },
        code(raw: ComputerCodeInput, abort: AbortSignal) {
          const signal = AbortSignal.any([abort, stopping])
          return guarded("Computer code", async () => {
            const input = ComputerCodeInput.parse(raw)
            const state = active(input.computerSessionID, sessionId, signal)
            if (state.program) throw new Error("Another computer program is running in this session")
            state.program = true
            const bounded = AbortSignal.any([signal, state.abort.signal, AbortSignal.timeout(30000)])
            /**
             * Steps may name their node instead of giving its ID: `{ name: "Equals" }`, with `role` to tell two apart, and `toName` for a
             * drag. One observation then serves every step, made here when the program has none fresh. A name matches exactly first,
             * then ignoring case; the node must offer the step's action. No match names what is there instead.
             */
            const named = async (state: State, steps: Record<string, unknown>[], revision?: unknown) => {
              const needs = steps.some((step) => step.nodeID === undefined || step.toNodeID === undefined && step.toName !== undefined)
              const fresh = state.observation && now() - state.observation.observedAt <= OBSERVATION_MAX_AGE_MS && (revision === undefined || revision === state.observation.revision) ? state.observation : undefined
              const observation = needs || revision === undefined ? fresh ?? await observeReady(state.id, sessionId, bounded) : fresh
              const find = (name: unknown, role: unknown, action: string) => {
                if (typeof name !== "string") throw new Error(`${action}: give nodeID, or name (and role) of the node`)
                const usable = (observation?.nodes ?? []).filter((node) => !node.secure && (node.actions as string[]).includes(action) && (role === undefined || node.role === role))
                const node = usable.find((node) => node.name === name) ?? usable.find((node) => node.name.toLowerCase() === name.toLowerCase())
                if (node) return node.id
                const offered = [...new Set(usable.map((node) => node.name).filter(Boolean))].slice(0, 30)
                throw new Error(`${action}: no node named "${name}"${role ? ` with role ${role}` : ""} offers ${action}${offered.length ? `; nodes that do: ${offered.map((one) => JSON.stringify(one)).join(", ")}` : ""}`)
              }
              const resolved = steps.map(({ name, role, toName, ...step }) => ({
                ...step,
                ...(step.nodeID === undefined ? { nodeID: find(name, role, String(step.action)) } : {}),
                ...(step.toNodeID === undefined && toName !== undefined ? { toNodeID: find(toName, undefined, "drag") } : {}),
              }))
              return { observation, revision: observation?.revision ?? revision, steps: resolved }
            }
            /**
             * After an action that went through, the app is given a moment to settle (two equal observations in a row, at most about a
             * second) and the result carries what changed: the nodes whose role, name or value were not there before, with the new
             * observation's revision, so the next step needs no observation of its own.
             */
            const settled = async <T extends object>(state: State, before: ComputerObservation | undefined, result: T): Promise<T | (T & { after: unknown })> => {
              if ((result as { ok?: boolean }).ok === false || !before) return result
              // The action already reached the app: a failed look afterwards (the window closed, another took focus) keeps its report.
              try { return await settle(state, before, result) }
              catch (error) { return { ...result, after: { error: `Observation after the action failed: ${error instanceof Error ? error.message : String(error)}`, verified: false, next: "Do not repeat the action; observe again or select the window it opened." } } }
            }
            const settle = async <T extends object>(state: State, before: ComputerObservation, result: T): Promise<T & { after: unknown }> => {
              const key = (node: ComputerObservation["nodes"][number]) => `${node.role}\u0000${node.name}\u0000${node.value ?? ""}`
              const signature = (observation: ComputerObservation) => observation.nodes.map(key).join("\u0001")
              const deadline = Date.now() + 1000
              let latest = await observe(state.id, sessionId, bounded)
              while (Date.now() < deadline) {
                await Bun.sleep(60)
                const next = await observe(state.id, sessionId, bounded)
                const same = signature(next) === signature(latest)
                latest = next
                if (same) break
              }
              const had = new Map<string, number>()
              for (const node of before.nodes) had.set(key(node), (had.get(key(node)) ?? 0) + 1)
              const changed = latest.nodes.filter((node) => { const count = had.get(key(node)) ?? 0; if (count > 0) { had.set(key(node), count - 1); return false } return true })
              const removed = [...had.values()].reduce((sum, count) => sum + count, 0)
              // The target re-read after the action: a change there is evidence the action took effect; none is reported, never assumed.
              const seen = changed.length > 0 || removed > 0
              return { ...result, verified: seen, ...(seen ? {} : { next: NO_EFFECT }), after: { revision: latest.revision, effect: seen ? "changed" : "none_seen", changed: changed.slice(0, 20).map(({ id, role, name, value }) => ({ id, role, name, ...(value !== undefined ? { value } : {}) })), ...(changed.length > 20 ? { more: changed.length - 20 } : {}), ...(removed ? { removed } : {}) } }
            }
            try {
              const execute = () => runComputerProgram(input.code, bounded, (name, raw) => operation(name, withinRange(raw)).catch((error) => { const issue = readableIssue(name, error); throw issue instanceof Error ? new Error(withNext(issue.message)) : issue }))
              const operation = async (name: string, args: unknown) => {
                active(state.id, sessionId, bounded)
                // Reads take no arguments; extra ones (a revision, a screenshot flag) are ignored rather than refused.
                if (name === "observe") return observeReady(state.id, sessionId, bounded)
                if (mutations.has(name)) {
                  const action = name as SemanticAction["action"], before = await named(state, [{ ...(args as Record<string, unknown>), action }], (args as { revision?: unknown } | undefined)?.revision)
                  // The resolved step: its node, without name, role or toName, on the observation it was resolved against.
                  const { action: _action, ...input } = { ...before.steps[0], ...(before.revision !== undefined ? { revision: before.revision } : {}) } as Record<string, unknown>
                  return settled(state, before.observation, await act(state.id, sessionId, input, action, bounded))
                }
                if (name === "batch") {
                  const request = args as { revision?: unknown; steps?: unknown }
                  if (!Array.isArray(request?.steps)) return batch(state.id, sessionId, args, bounded)
                  const before = await named(state, request.steps as Record<string, unknown>[], request.revision)
                  return settled(state, before.observation, await batch(state.id, sessionId, { ...request, revision: before.revision, steps: before.steps }, bounded))
                }
                if (name === "selectWindow") return selectWindow(state.id, sessionId, args, bounded)
                if (name === "reopen") return reopen(state.id, sessionId, args, bounded)
                if (name === "status") { return { target: structuredClone(state.target), mode: state.mode, expiresAt: state.expiresAt, revision: state.revision, audit: structuredClone(state.audit) } }
                if (name === "windows") {
                  if (!os.windows) throw new Error("Window discovery is unavailable")
                  await target(state, bounded)
                  return os.windows(state.target, bounded)
                }
                if (name === "waitFor") {
                  const match = z.strictObject({ name: z.string().max(256).optional(), role: z.string().max(256).optional(), value: z.string().max(256).optional(), timeoutMs: z.number().int().min(0).max(10000).default(3000) }).refine((q) => q.name !== undefined || q.role !== undefined || q.value !== undefined, "Specify a name, role or value").parse(args)
                  const deadline = Date.now() + match.timeoutMs
                  // Each look walks the whole window tree: the wait between looks grows (100 ms up to 500 ms) so a long wait does not load the app.
                  let pause = 100
                  do {
                    const observation = await observe(state.id, sessionId, bounded)
                    const node = observation.nodes.find((node) => !node.secure && (match.name === undefined || node.name === match.name) && (match.role === undefined || node.role === match.role) && (match.value === undefined || node.value === match.value))
                    if (node) return { matched: true, node, observation }
                    if (Date.now() >= deadline) return { matched: false, observation }
                    await Bun.sleep(Math.min(pause, Math.max(1, deadline - Date.now())))
                    pause = Math.min(500, pause * 2)
                    bounded.throwIfAborted()
                  } while (true)
                }
                throw new Error("Unknown computer operation")
              }
              const report = state.mode === "control" && os.program ? await os.program(state.target, bounded, execute) : await execute()
              return { ...result("Computer code", report, { computerSessionID: state.id, ok: report.ok, toolCalls: report.toolCalls.length }), isError: !report.ok }
            } finally { state.program = false }
          })
        },
      }
    },
    stop() { for (const state of sessions.values()) clear(state); sessions.clear(); captures.clear(); os.stop?.() },
  }
}
