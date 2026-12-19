import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createIdFactory } from "@mendcode/protocol"
import type { EngineEvent } from "@mendcode/kernel"
import { createTurnMapper } from "../src"
import { claudeEditCall, claudeInputPatch, UNPLACED_HUNK } from "../src/edit-diff"

const ids = createIdFactory()
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function project() {
  const dir = mkdtempSync(path.join(tmpdir(), "mendcode-claude-edit-"))
  dirs.push(dir)
  return dir
}

const stream = (event: unknown) => ({ type: "stream_event", event })
/** The main agent's call, streamed as Claude Code streams it. */
function mainCall(index: number, id: string, name: string, input: unknown) {
  return [
    stream({ type: "content_block_start", index, content_block: { type: "tool_use", id, name, input: {} } }),
    stream({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } }),
    stream({ type: "content_block_stop", index }),
  ]
}
/** A sub-agent's call and its result, as Claude Code sends them: whole messages, and no `tool_use_result` on the result. */
const agentCall = (id: string, name: string, input: unknown) => ({ type: "assistant", parent_tool_use_id: "toolu_agent", message: { model: "claude-sonnet-5-5", content: [{ type: "tool_use", id, name, input }] } })
const agentResult = (id: string, content: string, isError = false) => ({ type: "user", parent_tool_use_id: "toolu_agent", message: { content: [{ type: "tool_result", tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] } })

function turn() {
  const events: EngineEvent[] = []
  const mapper = createTurnMapper({ newItemId: () => ids("item"), emit: (event) => void events.push(event), model: "claude-sonnet-5-5" })
  const feed = (...messages: unknown[]) => { for (const message of messages.flat()) mapper.accept(message as never) }
  feed(mainCall(0, "toolu_agent", "Agent", { description: "Tidy the notes", prompt: "Tidy notes.txt", subagent_type: "general-purpose" }))
  const completed = () => events.filter((event): event is Extract<EngineEvent, { type: "item.completed" }> => event.type === "item.completed")
  return { feed, completed, events }
}

test("a sub-agent's Edit shows the diff it made, placed in the file with its line numbers and the lines around it", () => {
  const dir = project()
  const file = path.join(dir, "notes.txt")
  writeFileSync(file, Array.from({ length: 20 }, (_, i) => (i === 9 ? "status: DONE" : `line ${i + 1}`)).join("\n") + "\n")
  const t = turn()
  t.feed(agentCall("toolu_e1", "Edit", { file_path: file, old_string: "status: todo", new_string: "status: DONE", replace_all: false }), agentResult("toolu_e1", `The file ${file} has been updated successfully.`))
  const [done] = t.completed()
  expect(done).toMatchObject({ status: "ok", meta: { agentParent: expect.any(String) } })
  expect(done!.text).toBe(["@@ -4,13 +4,13 @@", " line 4", " line 5", " line 6", " line 7", " line 8", " line 9", "-status: todo", "+status: DONE", " line 11", " line 12", " line 13", " line 14", " line 15", " line 16"].join("\n"))
  expect(done!.text).not.toContain("has been updated")
})

test("a sub-agent's MultiEdit shows every change of the call as one diff of the file", () => {
  const dir = project()
  const file = path.join(dir, "list.txt")
  writeFileSync(file, "ALPHA\nbeta\nGAMMA\n")
  const t = turn()
  t.feed(agentCall("toolu_m", "MultiEdit", { file_path: file, edits: [{ old_string: "alpha", new_string: "ALPHA" }, { old_string: "gamma", new_string: "GAMMA" }] }), agentResult("toolu_m", `Applied 2 edits to ${file}`))
  expect(t.completed()[0]!.text).toBe("@@ -1,3 +1,3 @@\n-alpha\n-beta\n-gamma\n+ALPHA\n+beta\n+GAMMA")
})

test("a sub-agent's Write carries what it put in the file, as the main agent's does, for the write card", () => {
  const t = turn()
  t.feed(agentCall("toolu_w", "Write", { file_path: "/work/b.txt", content: "one\ntwo\n" }), agentResult("toolu_w", "File created successfully at: /work/b.txt"))
  const [done] = t.completed()
  expect(done).toMatchObject({ status: "ok", text: "File created successfully at: /work/b.txt" })
  expect(JSON.parse(done!.toolInput!)).toEqual({ file_path: "/work/b.txt", content: "one\ntwo\n" })
})

test("an edit that cannot be placed (its file is gone) still shows its old and new text, without line numbers", () => {
  const t = turn()
  t.feed(agentCall("toolu_g", "Edit", { file_path: "/nowhere/gone.ts", old_string: "const a = 1", new_string: "const a = 2" }), agentResult("toolu_g", "The file /nowhere/gone.ts has been updated successfully."))
  expect(t.completed()[0]!.text).toBe(`${UNPLACED_HUNK}\n-const a = 1\n+const a = 2`)
})

test("a failed edit keeps Claude Code's error and shows no diff", () => {
  const t = turn()
  t.feed(agentCall("toolu_x", "Edit", { file_path: "/work/a.ts", old_string: "x", new_string: "y" }), agentResult("toolu_x", "String to replace not found in file.", true))
  expect(t.completed()[0]).toMatchObject({ status: "error", text: "String to replace not found in file." })
})

test("a main-agent edit whose result has no structured patch gets the diff from its call; one with a patch keeps Claude Code's", () => {
  const dir = project()
  const file = path.join(dir, "a.txt")
  writeFileSync(file, "first\nSECOND\nthird\n")
  const t = turn()
  // Two results in one message: Claude Code's `tool_use_result` describes only one of them, so neither takes it.
  t.feed(mainCall(1, "toolu_e2", "Edit", { file_path: file, old_string: "second", new_string: "SECOND" }), mainCall(2, "toolu_w2", "Write", { file_path: "/work/c.txt", content: "x" }))
  t.feed({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_e2", content: `The file ${file} has been updated successfully.` }, { type: "tool_result", tool_use_id: "toolu_w2", content: "File created successfully at: /work/c.txt" }] }, tool_use_result: { type: "create", filePath: "/work/c.txt" } })
  const [edit, write] = t.completed()
  expect(edit!.text).toBe("@@ -1,3 +1,3 @@\n first\n-second\n+SECOND\n third")
  expect(write!.text).toBe("File created successfully at: /work/c.txt")
})

test("an edit's stored diff is bounded: a huge change keeps its first lines and says how many more there were", () => {
  const call = claudeEditCall("Edit", { file_path: "/x", old_string: "a", new_string: Array.from({ length: 5000 }, (_, i) => `row ${i}`).join("\n") })!
  const patch = claudeInputPatch(call, undefined)
  expect(Buffer.byteLength(patch)).toBeLessThanOrEqual(50_100)
  expect(patch.split("\n").length).toBeLessThanOrEqual(2_001)
  expect(patch).toMatch(/\[output truncated: [\d]+ more lines\]$/)
})

test("an edit placed in a file where its new text repeats, or that replaced every match, is not guessed at: it goes without numbers", () => {
  const twice = claudeInputPatch(claudeEditCall("Edit", { file_path: "/x", old_string: "a", new_string: "b" })!, "b\nb\n")
  expect(twice.startsWith(UNPLACED_HUNK)).toBe(true)
  const all = claudeInputPatch(claudeEditCall("Edit", { file_path: "/x", old_string: "a", new_string: "c", replace_all: true })!, "c\n")
  expect(all.startsWith(UNPLACED_HUNK)).toBe(true)
  expect(claudeEditCall("Read", { file_path: "/x" })).toBeUndefined()
  expect(claudeEditCall("MultiEdit", { file_path: "/x", edits: [{ old_string: "a" }] })).toBeUndefined()
})
