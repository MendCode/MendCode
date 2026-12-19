import { expect, test } from "bun:test"
import { createIdFactory, type SessionEvent } from "@mendcode/protocol"
import { buildDigest } from "../../dream/src/digest"
import { REVIEW_DIGEST_LIMITS, reviewDigest } from "../src/memory-review-digest"

const ids = createIdFactory()
const SECRET = "sk-abcdEFGH1234ijklMNOP5678"

type Message = { user?: string; agent?: string; meta?: Record<string, string | boolean> }
/** One turn per message: the user's line (with optional item meta), then the agent's answer. */
function conversation(messages: Message[]) {
  const sessionId = ids("session")
  let seq = 0
  const events: SessionEvent[] = []
  const add = (event: Record<string, unknown>) => void events.push({ sessionId, seq: ++seq, at: 0, ...event } as SessionEvent)
  for (const message of messages) {
    const turnId = ids("turn")
    add({ type: "turn.started", turnId, queueId: ids("queue") })
    if (message.user !== undefined) {
      const itemId = ids("item")
      add({ type: "item.started", turnId, itemId, kind: "user_message", ...(message.meta ? { meta: message.meta } : {}) })
      add({ type: "item.completed", itemId, status: "ok", text: message.user })
    }
    if (message.agent !== undefined) {
      const itemId = ids("item")
      add({ type: "item.started", turnId, itemId, kind: "agent_message" })
      add({ type: "item.completed", itemId, status: "ok", text: message.agent })
    }
    add({ type: "turn.completed", turnId })
  }
  return events
}

const longAnswer = (n: number) => `Answer ${n}: ${"the build ran and every check passed again ".repeat(30)}`

test("a rule the user said mid-session reaches the review even when the agent's long answers fill the session digest", () => {
  const events = conversation([
    { user: "Set up the comparison runs for this repository", agent: longAnswer(1) },
    { user: "When you finish, remove the worktrees you created so the disk does not fill up", agent: longAnswer(2) },
    { user: "Use the built-in sessions for isolated runs, not containers", agent: longAnswer(3) },
    { user: "How long until the second run finishes?", agent: longAnswer(4) },
    { user: "Is it close?", agent: longAnswer(5) },
    { user: "And now?", agent: longAnswer(6) },
    { user: "Show me the totals", agent: longAnswer(7) },
    { user: "Merge the better one", agent: longAnswer(8) },
  ])
  const digest = reviewDigest(events)
  expect(buildDigest(events).lines.join("\n")).not.toContain("remove the worktrees")
  expect(digest).toContain("user: When you finish, remove the worktrees you created")
  expect(digest).toContain("user: Use the built-in sessions for isolated runs, not containers")
  expect(digest).toContain("user: Merge the better one")
  expect(digest).toContain("agent: Answer 1")
  expect(digest.length).toBeLessThanOrEqual(REVIEW_DIGEST_LIMITS.chars)
})

test("notices, sub-agent briefs, shell commands and the daemon's own messages are not read as the user speaking", () => {
  const digest = reviewDigest(conversation([
    { user: "Ship the fix as a pull request", agent: "Opened it." },
    { user: "goal · continuing", meta: { notice: true }, agent: "Still working." },
    { user: "Research the parser, read only, answer in English", meta: { agentParent: "call_1" } },
    { user: "git status", meta: { shell: true } },
    { user: "[background task bg_1 exited 0 after 2s: bun test] last output: 12 pass" },
    { user: "Background command \"Wait for the run\" completed (exit code 0)" },
    { user: "<mendcode_comments count=\"1\"><comment n=\"1\">too long, keep status lines short</comment></mendcode_comments>" },
  ]))
  expect(digest).toContain("user: Ship the fix as a pull request")
  expect(digest).toContain("too long, keep status lines short")
  expect(digest).not.toContain("<comment")
  for (const text of ["goal · continuing", "Research the parser", "git status", "background task", "Background command"]) expect(digest).not.toContain(text)
})

test("long messages keep their start and their end, and secrets are redacted", () => {
  const ask = `Please review the release plan ${"with all the details we discussed ".repeat(120)}and never publish on a Friday. My key is ${SECRET}`
  const digest = reviewDigest(conversation([{ user: ask, agent: "Noted." }, { user: "And the changelog?", agent: "Updated." }]))
  expect(digest).toContain("user: Please review the release plan")
  expect(digest).toContain("never publish on a Friday")
  expect(digest).not.toContain(SECRET)
  expect(digest.length).toBeLessThanOrEqual(REVIEW_DIGEST_LIMITS.chars)
})

test("a range with more messages than fit keeps the first request and the newest messages, inside the bound", () => {
  const digest = reviewDigest(conversation(Array.from({ length: 80 }, (_, n) => ({ user: `message number ${n} ${"z".repeat(90)}`, agent: `reply ${n}` }))))
  expect(digest).toContain("message number 0 ")
  expect(digest).toContain("message number 79 ")
  expect(digest).not.toContain("message number 1 ")
  expect(digest.length).toBeLessThanOrEqual(REVIEW_DIGEST_LIMITS.chars)
})

test("a range where only the daemon wrote is empty", () => {
  expect(reviewDigest(conversation([{ user: "goal · continuing", meta: { notice: true }, agent: "Working." }]))).toBe("")
  expect(reviewDigest([])).toBe("")
})
