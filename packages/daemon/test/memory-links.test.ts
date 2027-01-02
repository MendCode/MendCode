import { expect, test } from "bun:test"
import { createIdFactory, type MemoryEntry } from "@mendcode/protocol"
import { closestLinks } from "../src/memory-links"

const ids = createIdFactory()
const entry = (text: string, patch: Partial<MemoryEntry> = {}): MemoryEntry => ({ memoryId: ids("memory"), scope: "project", directory: "/repo", text, category: "commands", status: "saved", source: "agent", createdAt: 1, updatedAt: 1, ...patch })
const pairs = (entries: MemoryEntry[], linked: string[] = [], only?: MemoryEntry) => {
  const text = new Map(entries.map((memory) => [memory.memoryId, memory.text]))
  return closestLinks(entries, new Set(linked), only?.memoryId).map((link) => [text.get(link.from)!, text.get(link.to)!].sort())
}

const backup = entry("The nightly backup of the database goes to the vault")
const restore = entry("Restoring the database starts from the nightly backup")
const colour = entry("Buttons use the accent colour of the theme")

test("memories about the same topic are tied once; one about something else stays alone", () => {
  expect(pairs([backup, restore, colour])).toEqual([[restore.text, backup.text].sort()])
})

test("a memory with a link already is left as it is, and only the one just saved is looked at", () => {
  expect(pairs([backup, restore, colour], [backup.memoryId, restore.memoryId])).toEqual([])
  expect(pairs([backup, restore, colour], [], colour)).toEqual([])
  expect(pairs([backup, restore, colour], [], restore)).toHaveLength(1)
})

test("pending, archived and this-chat-only memories are not tied, nor two of different projects", () => {
  expect(pairs([backup, { ...restore, status: "pending" }])).toEqual([])
  expect(pairs([backup, { ...restore, status: "archived" }])).toEqual([])
  expect(pairs([backup, { ...restore, scope: "session" }])).toEqual([])
  expect(pairs([backup, { ...restore, directory: "/other" }])).toEqual([])
})
