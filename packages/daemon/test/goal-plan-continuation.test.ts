import { afterEach, describe, expect, test } from "bun:test"
import { todoTool, type ModelEvent, type ModelMessage, type ModelRequest } from "@mendcode/engine-native"
import type { SessionId } from "@mendcode/protocol"
import { DRIFT_GOAL_TURNS } from "../src/goal-plan"
import { boot, callTool, openSession, stop, until, type NativeHarness, type Step } from "./native-harness"

const harnesses: NativeHarness[] = []
afterEach(async () => {
  for (const h of harnesses.splice(0).reverse()) await h.cleanup()
})

async function start(steps: Step[]) {
  const h = await boot({ steps, extraTools: [todoTool] })
  harnesses.push(h)
  return h
}

/** A scripted call that answers only when opened. */
function gate(events: ModelEvent[]) {
  let open!: () => void
  const opened = new Promise<void>((resolve) => (open = resolve))
  const step: Step = (request: ModelRequest) =>
    new Promise<ModelEvent[]>((resolve, reject) => {
      request.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })
      void opened.then(() => resolve(events))
    })
  return { step, open }
}

const lastUser = (request: ModelRequest) => (request.messages.findLast((message: ModelMessage) => message.role === "user") as { content: string }).content
const goalOf = (h: NativeHarness, sessionId: SessionId) => h.store.goals.current(sessionId)?.goal
const turnsDone = (h: NativeHarness, sessionId: SessionId) => h.store.turns.list(sessionId).filter((turn) => turn.status !== "running").length
const todo = (items: Array<[string, "pending" | "in_progress" | "done" | "cancelled"]>) => callTool("todo", { items: items.map(([text, status]) => ({ text, status })) })

/** The steering text of each goal turn, in order: the last user message of the request that opened it. */
const steeringTexts = (h: NativeHarness) =>
  h.requests
    .filter((request) => request.messages.at(-1)?.role === "user")
    .map(lastUser)
    .filter((text) => text.startsWith("Continue working toward the active goal"))

describe("goal continuation carries one plan and the user's messages", () => {
  test("messages sent mid-goal and the plan's open steps reach every later continuation, in order, even after a fresh todo list", async () => {
    const holdFirst = gate(stop("Started the data layer."))
    const holdSecond = gate(stop("Understood, the settings screen goes first."))
    const h = await start([
      // Continuation 1: the agent writes the plan and starts its first step.
      todo([["Build the data layer", "in_progress"], ["Build the main screen", "pending"], ["Ship the release build", "pending"]]),
      holdFirst.step,
      // The user's first message mid-goal.
      holdSecond.step,
      // The user's second message mid-goal.
      stop("Noted: dark mode too."),
      // Continuation 2: the drift seen in practice, a fresh unrelated list that drops the plan's open steps.
      todo([["Check the network state", "in_progress"]]),
      stop("Network checked."),
      // Continuation 3.
      callTool("update_goal", { status: "complete", note: "done" }),
      stop("Finished."),
    ])
    const sessionId = await openSession(h)
    await h.client.send({ type: "goal.set", sessionId, objective: "finish the phone app" })
    await until(() => h.requests.length >= 2)
    expect((await h.client.send({ type: "user.submit", sessionId, text: "do the settings screen before anything else", attachments: [] })).ok).toBe(true)
    holdFirst.open()
    await until(() => h.requests.length >= 3)
    expect((await h.client.send({ type: "user.submit", sessionId, text: "and add a dark mode switch with an animation", attachments: [] })).ok).toBe(true)
    holdSecond.open()
    await until(() => goalOf(h, sessionId)?.status === "complete")
    // Both messages arrived while the first goal turn ran, so they joined it (as in the real chat) instead of starting turns of their own.
    await until(() => turnsDone(h, sessionId) >= 3)

    const steerings = steeringTexts(h)
    expect(steerings.length).toBe(3)
    const [, second, third] = steerings as [string, string, string]

    // Continuation 2: the plan the agent wrote, and both messages, oldest first.
    expect(second).toContain("<goal_plan>")
    expect(second).toContain("[~] Build the data layer")
    expect(second).toContain("[ ] Build the main screen")
    expect(second).toContain("[ ] Ship the release build")
    const settings = second.indexOf("do the settings screen before anything else")
    const darkMode = second.indexOf("add a dark mode switch with an animation")
    expect(settings).toBeGreaterThan(-1)
    expect(darkMode).toBeGreaterThan(settings)
    expect(second).toContain("Noted: dark mode too.")

    // Continuation 3: the fresh list did not erase the plan; the open steps are still there, in their order, and so are the messages.
    for (const step of ["Build the data layer", "[ ] Build the main screen", "[ ] Ship the release build", "[~] Check the network state"]) expect(third).toContain(step)
    expect(third.indexOf("Build the main screen")).toBeLessThan(third.indexOf("Ship the release build"))
    expect(third.indexOf("do the settings screen before anything else")).toBeLessThan(third.indexOf("add a dark mode switch with an animation"))
    // The user's messages win over the objective; the old rule said the objective wins over them.
    expect(third).not.toContain("the objective wins")
    expect(third).toContain("Network checked.")
  }, 20_000)

  test(`a goal whose turns advance no plan step for ${DRIFT_GOAL_TURNS} turns is told to go back to the next step`, async () => {
    // Each side turn does new work (a new file), so the no-progress guard does not stop the goal first: the work is real, it is off the plan.
    const side = Array.from({ length: DRIFT_GOAL_TURNS }, (_, at) => [callTool("write", { path: `notes-${at}.md`, content: `side ${at}\n` }), stop(`side check ${at}`)]).flat()
    const h = await start([
      todo([["Write the parser", "done"], ["Write the printer", "in_progress"], ["Publish", "pending"]]),
      stop("Parser done."),
      ...side,
      callTool("update_goal", { status: "complete" }),
      stop("Finished."),
    ])
    const sessionId = await openSession(h)
    await h.client.send({ type: "goal.set", sessionId, objective: "write the formatter" })
    await until(() => goalOf(h, sessionId)?.status === "complete")
    const steerings = steeringTexts(h)
    expect(steerings.length).toBe(DRIFT_GOAL_TURNS + 2)
    // Turn 2 follows the turn that wrote the plan: no nudge. The last one follows the side checks.
    for (const text of steerings.slice(0, -1)) expect(text).not.toContain("advanced no step")
    expect(steerings.at(-1)).toContain(`The last ${DRIFT_GOAL_TURNS} goal turns advanced no step of this plan`)
    expect(steerings.at(-1)).toContain("Next: Write the printer")
  })
})
