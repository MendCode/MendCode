import { afterEach, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import type { ComputerCodeReport, ComputerNode, ComputerObserveReport, ComputerTarget } from "@mendcode/protocol"
import { NotDelivered, STALE_REF, type SemanticAction } from "../src/computer-accessibility"
import { createNativeComputer } from "../src/computer-native"
import { launchChild } from "../src/computer-app"
import { b80Fixture, data } from "./b80-fixtures"
import { signal } from "./b29-fixtures"

// A fake window server: the window can move, resize, change display or be minimized between an observation and the action, and the
// app can remove a node. Like the real helpers, the fake backend reads the node's live bounds when it acts and records where the
// pointer event would land. No real application, window, pointer or permission is touched.
type Rect = { x: number; y: number; width: number; height: number }
type Placed = { node: ComputerNode; offset: (window: Rect) => Rect }
const fixtures: ReturnType<typeof b80Fixture>[] = []
afterEach(() => { for (const f of fixtures.splice(0)) f.close() })

function windowServer() {
  const f = b80Fixture(); fixtures.push(f)
  const server = { window: { x: 100, y: 80, width: 640, height: 480 } as Rect, scale: 2, minimized: false, number: 4242 as number | undefined, front: undefined as ComputerTarget | undefined }
  const placed: Placed[] = [
    { node: { id: "0", role: "AXWindow", name: "Project", states: ["enabled"], actions: [] }, offset: (w) => ({ x: 0, y: 0, width: w.width, height: w.height }) },
    // Pinned to the top left corner.
    { node: { id: "0.1", role: "AXButton", name: "Save", states: ["enabled"], actions: ["press", "click"] }, offset: () => ({ x: 20, y: 40, width: 80, height: 24 }) },
    // Pinned to the right edge: a resize moves it inside the window.
    { node: { id: "0.2", role: "AXButton", name: "Close", states: ["enabled"], actions: ["press", "click", "scroll"] }, offset: (w) => ({ x: w.width - 60, y: 40, width: 40, height: 24 }) },
    { node: { id: "0.3", role: "AXTextField", name: "Search", value: "", states: ["enabled"], actions: ["setValue", "typeText"] }, offset: () => ({ x: 20, y: 80, width: 200, height: 24 }) },
  ]
  const live = (id: string) => {
    const item = placed.find((one) => one.node.id === id)
    if (!item) return undefined
    const r = item.offset(server.window)
    return { x: server.window.x + r.x, y: server.window.y + r.y, width: r.width, height: r.height }
  }
  const landed: { action: string; nodeID: string; at?: [number, number] }[] = [], focusRequests: string[] = []
  const os = f.ax.os
  os.observe = async (_, abort) => {
    abort.throwIfAborted()
    return { nodes: placed.map(({ node }) => ({ ...structuredClone(node), bounds: live(node.id)! })), truncated: false, scale: server.scale, ...(server.number ? { windowNumber: server.number } : {}) }
  }
  os.windows = async (_, abort) => { abort.throwIfAborted(); f.ax.calls.push("windows"); return [{ id: "w1", name: "Project", bounds: { ...server.window }, scale: server.scale, focused: true as const, ...(server.minimized ? { minimized: true as const } : {}) }] }
  os.foreground = async () => ({ ...(server.front ?? f.ax.state.target) })
  // Anything that would bring the app or a window forward is recorded: background control must never ask for it.
  os.activate = async (target) => { focusRequests.push("activate"); return target }
  os.selectWindow = async (target) => { focusRequests.push("selectWindow"); return target }
  os.reopen = async (target) => { focusRequests.push("reopen"); return { target, opened: false } }
  const perform = (step: SemanticAction) => {
    const bounds = live(step.nodeID)
    // What every helper does right before an effect: the retained element must still be there, else a stale-ref refusal.
    if (!bounds) throw new NotDelivered(STALE_REF)
    const pointer = ["click", "scroll", "drag"].includes(step.action)
    landed.push({ action: step.action, nodeID: step.nodeID, ...(pointer ? { at: [bounds.x + bounds.width / 2, bounds.y + bounds.height / 2] as [number, number] } : {}) })
  }
  os.action = async (_, step) => { perform(step); return { method: ["press", "setValue"].includes(step.action) ? "accessibility" as const : "posted_event" as const } }
  os.batch = async (_, steps) => {
    const outcomes: { index: number; outcome: "dispatched" | "failed"; error?: string }[] = []
    for (const [index, step] of steps.entries()) {
      try { perform(step); outcomes.push({ index, outcome: "dispatched" }) } catch (error) { outcomes.push({ index, outcome: "failed", error: (error as Error).message }); break }
    }
    return outcomes
  }
  return { f, server, placed, live, landed, focusRequests }
}

async function controlled() {
  const w = windowServer()
  const session = await w.f.start("control")
  w.f.ax.calls.length = 0
  return { ...w, id: session.computerSessionID }
}
const run = async (w: Awaited<ReturnType<typeof controlled>>, code: string) => w.f.port.code!({ computerSessionID: w.id, code }, signal())
const value = <T>(result: Awaited<ReturnType<typeof run>>) => data<ComputerCodeReport>(result).value as T
const center = (r: Rect): [number, number] => [r.x + r.width / 2, r.y + r.height / 2]

test("a window moved between the observation and a click: the click lands on the node where it is now, and the move is reported", async () => {
  const w = await controlled()
  const observed = value<{ revision: number }>(await run(w, "return await tools.observe({})"))
  w.server.window = { ...w.server.window, x: 900, y: 500 }
  const result = value<Record<string, unknown>>(await run(w, `return await tools.click({ revision: ${observed.revision}, nodeID: "0.1" })`))
  expect(result).toMatchObject({ outcome: "dispatched", sent: true, windowChanged: "moved", delivery: "delivered_unverified" })
  expect(w.landed).toEqual([{ action: "click", nodeID: "0.1", at: center(w.live("0.1")!) }])
  // The button sits 20,40 inside the window and is 80x24: its centre follows the window to 900,500.
  expect(w.landed[0]!.at).toEqual([960, 552])
})

test("a window resized between the observation and a click: a node pinned to the right edge is clicked at its new place", async () => {
  const w = await controlled()
  const observed = value<{ revision: number }>(await run(w, "return await tools.observe({})"))
  const before = center(w.live("0.2")!)
  w.server.window = { ...w.server.window, width: 1000, height: 700 }
  const result = value<Record<string, unknown>>(await run(w, `return await tools.click({ revision: ${observed.revision}, nodeID: "0.2" })`))
  expect(result).toMatchObject({ outcome: "dispatched", windowChanged: "resized" })
  expect(w.landed[0]!.at).toEqual(center(w.live("0.2")!))
  expect(w.landed[0]!.at).not.toEqual(before)
})

test("a window that went to a display with another scale is reported as rescaled and the scroll still lands on the node", async () => {
  const w = await controlled()
  const observed = value<{ revision: number }>(await run(w, "return await tools.observe({})"))
  w.server.scale = 1
  w.server.window = { ...w.server.window, x: 2000 }
  const result = value<Record<string, unknown>>(await run(w, `return await tools.scroll({ revision: ${observed.revision}, nodeID: "0.2", direction: "down", amount: 200 })`))
  expect(result).toMatchObject({ outcome: "dispatched", windowChanged: "rescaled" })
  expect(w.landed[0]).toEqual({ action: "scroll", nodeID: "0.2", at: center(w.live("0.2")!) })
})

test("an unchanged window adds no window fact, and press and setValue never read the window at all", async () => {
  const w = await controlled()
  const still = value<Record<string, unknown>>(await run(w, `const o = await tools.observe({}); return await tools.click({ revision: o.revision, nodeID: "0.1" })`))
  expect(still).not.toHaveProperty("windowChanged")
  const observed = value<{ revision: number }>(await run(w, "return await tools.observe({})"))
  w.server.window = { x: 0, y: 0, width: 300, height: 200 }
  w.f.ax.calls.length = 0
  const pressed = value<Record<string, unknown>>(await run(w, `return await tools.press({ revision: ${observed.revision}, nodeID: "0.1" })`))
  expect(pressed).toMatchObject({ outcome: "dispatched", method: "accessibility" })
  expect(pressed).not.toHaveProperty("windowChanged")
  expect(w.f.ax.calls).not.toContain("windows")
})

test("a batch after a move lands every step on the live nodes and reports the move once", async () => {
  const w = await controlled()
  const observed = value<{ revision: number }>(await run(w, "return await tools.observe({})"))
  w.server.window = { ...w.server.window, x: 10, y: 10, width: 800 }
  const result = value<{ ok: boolean; windowChanged: string; steps: { outcome: string }[] }>(await run(w, `return await tools.batch({ revision: ${observed.revision}, steps: [{ action: "click", nodeID: "0.1" }, { action: "setValue", nodeID: "0.3", value: "hello" }, { action: "click", nodeID: "0.2" }] })`))
  expect(result.ok).toBe(true)
  expect(result.windowChanged).toBe("resized")
  expect(w.landed.map((one) => one.at ?? one.action)).toEqual([center(w.live("0.1")!), "setValue", center(w.live("0.2")!)])
})

test("a window minimized after the observation refuses a click with WINDOW_CHANGED: nothing sent, safe to retry, restore first", async () => {
  const w = await controlled()
  const observed = value<{ revision: number }>(await run(w, "return await tools.observe({})"))
  w.server.minimized = true
  const result = await run(w, `return await tools.click({ revision: ${observed.revision}, nodeID: "0.1" })`)
  expect(result.isError).toBe(true)
  expect(result.output).toContain("WINDOW_CHANGED")
  expect(result.output).toContain("not delivered")
  expect(result.output).toContain("Next: Restore it with tools.selectWindow")
  expect(w.landed).toEqual([])
})

test("a node the app removed after the observation is a recoverable STALE_REF; observing again and acting works without a new session", async () => {
  const w = await controlled()
  const observed = value<{ revision: number }>(await run(w, "return await tools.observe({})"))
  const removed = w.placed.splice(1, 1)[0]!
  const result = await run(w, `return await tools.press({ revision: ${observed.revision}, nodeID: "0.1" })`)
  expect(result.isError).toBe(true)
  expect(result.output).toContain("STALE_REF")
  expect(result.output).toContain("not delivered")
  expect(result.output.match(/Next: Observe again, then act on the new revision/g)).toHaveLength(1)
  expect(w.landed).toEqual([])
  // The app rebuilt the button: a new observation finds it and the same session acts on it.
  w.placed.splice(1, 0, removed)
  const again = value<Record<string, unknown>>(await run(w, `const o = await tools.observe({}); return await tools.press({ revision: o.revision, nodeID: "0.1" })`))
  expect(again).toMatchObject({ outcome: "dispatched" })
  // In a batch the stale step stops it, says STALE_REF, and is safe to retry.
  const observedAgain = value<{ revision: number }>(await run(w, "return await tools.observe({})"))
  w.placed.splice(2, 1)
  const batch = value<{ steps: { outcome: string; retry: string; error?: string }[] }>(await run(w, `return await tools.batch({ revision: ${observedAgain.revision}, steps: [{ action: "press", nodeID: "0.1" }, { action: "press", nodeID: "0.2" }] })`))
  expect(batch.steps[1]).toMatchObject({ outcome: "failed", retry: "safe" })
  expect(batch.steps[1]!.error).toContain("STALE_REF")
})

test("background control: with another app in front every action goes to the bound app and nothing asks to bring it forward", async () => {
  const w = await controlled()
  const other = { pid: 7, bundleID: "local.other", appName: "Other App" }
  w.server.front = other
  const single = value<Record<string, unknown>>(await run(w, `const o = await tools.observe({}); return await tools.click({ revision: o.revision, nodeID: "0.1" })`))
  expect(single).toMatchObject({ outcome: "dispatched", method: "posted_event", disruption: "event_to_app", foregroundChanged: false })
  const batch = value<Record<string, unknown>>(await run(w, `const o = await tools.observe({}); return await tools.batch({ revision: o.revision, steps: [{ action: "press", nodeID: "0.1" }, { action: "setValue", nodeID: "0.3", value: "x" }, { action: "typeText", nodeID: "0.3", value: "y" }, { action: "scroll", nodeID: "0.2", direction: "down" }] })`))
  expect(batch).toMatchObject({ ok: true, foregroundChanged: false })
  expect(w.landed.map((one) => one.action)).toEqual(["click", "press", "setValue", "typeText", "scroll"])
  expect(w.focusRequests).toEqual([])
})

test("observe with a screenshot captures the window itself by its number on macOS, wherever it moved and also behind other windows", async () => {
  const w = await controlled()
  w.server.window = { ...w.server.window, x: 1200, y: 600 }
  const result = await w.f.port.observe!({ computerSessionID: w.id, screenshot: true }, signal())
  const report = JSON.parse(result.output) as ComputerObserveReport & { screenshot?: unknown }
  expect(report.windowNumber).toBe(4242)
  expect(report.screenshot).toBeDefined()
  // The last capture is the window's; the first one was the session's bootstrap capture of the display.
  const shot = w.f.os.calls.findLast((call) => call[0] === "/usr/sbin/screencapture")!
  expect(shot).toContain("-l")
  expect(shot[shot.indexOf("-l") + 1]).toBe("4242")
  expect(shot).not.toContain("-R")
})

test("without a window number the screenshot region is the window's bounds read again right before the capture", async () => {
  const w = await controlled()
  w.server.number = undefined
  await w.f.port.observe!({ computerSessionID: w.id }, signal())
  // The window moves after the observation: the capture follows it, not the observed position.
  const observe = w.f.ax.os.observe!
  w.f.ax.os.observe = async (target, abort, ...rest) => {
    const seen = await observe(target, abort, ...rest)
    w.server.window = { x: 333, y: 222, width: 500, height: 400 }
    return seen
  }
  w.f.os.calls.length = 0
  await w.f.port.observe!({ computerSessionID: w.id, screenshot: true }, signal())
  const shot = w.f.os.calls.find((call) => call[0] === "/usr/sbin/screencapture")!
  expect(shot[shot.indexOf("-R") + 1]).toBe("333,222,500,400")
})

// The native broker turns every helper's own words for a node that no longer validates into the one STALE_REF message.
const STAND_IN = `#!/bin/bash
while IFS= read -r line; do
  case "$line" in
    *'"method":"action"'*'"nodeID":"0.1"'*) echo '{"ok":false,"error":"Semantic node changed or is stale; observe again","delivery":"not_delivered","code":"stale_ref"}' ;;
    *'"method":"action"'*) echo '{"ok":false,"error":"Semantic node changed, is secure, or is stale; observe again","delivery":"not_delivered"}' ;;
    *'"method":"batch"'*) echo '{"ok":true,"value":[{"index":0,"outcome":"dispatched"},{"index":1,"outcome":"failed","error":"Semantic node is stale; observe again"}]}' ;;
    *) echo '{"ok":true,"value":null}' ;;
  esac
done
`
test.skipIf(process.platform === "win32")("the native broker reports a stale node from any helper as STALE_REF, not delivered", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mc-stale-"))
  const binary = path.join(dir, "stand-in")
  writeFileSync(binary, STAND_IN); chmodSync(binary, 0o700)
  const os = createNativeComputer(dir, { executable: binary, launch: launchChild })
  try {
    const target = { pid: 7, bundleID: "local.editor", appName: "Editor" }
    for (const nodeID of ["0.1", "0.2"]) {
      const refused = await os.action(target, { revision: 1, nodeID, action: "press", role: "AXButton" }, signal()).catch((error) => error)
      expect(refused).toBeInstanceOf(NotDelivered)
      expect(refused.message).toBe(STALE_REF)
    }
    const step = { revision: 1, nodeID: "0.1", action: "press" as const, role: "AXButton" }
    expect(await os.batch!(target, [step, step], signal())).toEqual([{ index: 0, outcome: "dispatched" }, { index: 1, outcome: "failed", error: STALE_REF }])
  } finally { os.stop?.(); rmSync(dir, { recursive: true, force: true }) }
})
