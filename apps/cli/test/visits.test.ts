import { expect, test } from "bun:test"
import { NO_VISITS, VISIT_MS, visitOrder, withStay, type Visits } from "../src/view/visits"

/** A person who opens the window and takes its first chat, staying `stay` ms in each. */
function walker(chats: Array<{ id: string; lastHumanAt?: number; activityAt: number }>, start: string) {
  let now = 1_000_000
  let openedAt = now
  let current = start
  let visits: Visits = NO_VISITS
  const order = () => visitOrder(chats, visits = withStay(visits, { id: current, openedAt, now }), current)
  return {
    order,
    press(stay: number) {
      now += stay
      const [next] = order()
      visits = { ...visits, walk: [...visits.walk.filter((id) => id !== current), current] }
      current = next!
      openedAt = now
      return current
    },
  }
}
const chats = [
  { id: "a", lastHumanAt: 900, activityAt: 900 }, { id: "b", lastHumanAt: 800, activityAt: 800 }, { id: "c", lastHumanAt: 700, activityAt: 700 },
  { id: "agent-new", activityAt: 5000 }, { id: "agent-old", activityAt: 100 },
]

test("the order is by visit, not by activity: the open chat is never first and the never visited come last, the busiest first", () => {
  expect(walker(chats, "a").order()).toEqual(["b", "c", "a", "agent-new", "agent-old"])
})

test("pressed again and again it goes on through the chats, and never bounces between two", () => {
  const person = walker(chats, "a")
  expect([person.press(VISIT_MS), person.press(300), person.press(300), person.press(300)]).toEqual(["b", "c", "agent-new", "agent-old"])
  // Once every chat was walked it starts over from the first.
  expect(person.press(300)).toBe("a")
})

test("staying five seconds is a visit: the next press goes back to the chat before", () => {
  const person = walker(chats, "a")
  expect(person.press(VISIT_MS)).toBe("b")
  expect(person.press(VISIT_MS)).toBe("a")
  expect(person.press(VISIT_MS)).toBe("b")
})

test("writing in a chat counts at once, however short the stay", () => {
  expect(withStay(NO_VISITS, { id: "a", openedAt: 100, now: 200, lastHumanAt: 150 }).at.get("a")).toBe(200)
  expect(withStay(NO_VISITS, { id: "a", openedAt: 100, now: 200, lastHumanAt: 50 })).toBe(NO_VISITS)
})
