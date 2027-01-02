import { afterEach, expect, test } from "bun:test"
import { createIdFactory, type MemoryEntry } from "@mendcode/protocol"
import { boot, openSession, say, stop, until, type NativeHarness } from "./native-harness"
import { closestMemories, findNearDuplicate, projectNamedIn } from "../src/memory-duplicates"
import { memoryExtractionPrompt } from "../src/memory-extract-prompt"

const all: NativeHarness[] = []
afterEach(async () => { for (const h of all.splice(0).reverse()) await h.cleanup() })
const ids = createIdFactory()
const entry = (text: string, patch: Partial<MemoryEntry> = {}): MemoryEntry => ({ memoryId: ids("memory"), scope: "user", text, category: "preferences", status: "saved", source: "agent", createdAt: 0, updatedAt: 0, ...patch })

test("a paraphrase of a kept rule is a near duplicate; a different rule that shares a word is not", () => {
  const kept = [entry("Responde siempre en español"), entry("Use bun for tests, never npm"), entry("Never commit secrets to the repository")]
  for (const again of ["Responder siempre en español", "Responderle siempre en español", "Responde en español", "Siempre responde en español."]) expect(findNearDuplicate(kept, again, "user")?.text).toBe("Responde siempre en español")
  expect(findNearDuplicate(kept, "Use bun for tests and never use npm for tests", "user")?.text).toBe("Use bun for tests, never npm")
  expect(findNearDuplicate(kept, "Never commit .env files", "user")).toBeUndefined()
  expect(findNearDuplicate(kept, "Responde en ruso al usuario de Moscú", "user")).toBeUndefined()
  expect(findNearDuplicate(kept, "Responde siempre en español", "project")).toBeUndefined()
})

test("two notes that differ only in a number are different memories", () => {
  const kept = [entry("The deploy script number 1 needs the staging flag", { scope: "project", category: "commands" }), entry("The api listens on port 3000 in development", { scope: "project", category: "commands" })]
  expect(findNearDuplicate(kept, "The deploy script number 2 needs the staging flag", "project")).toBeUndefined()
  expect(findNearDuplicate(kept, "The api listens on port 3001 in development", "project")).toBeUndefined()
  expect(findNearDuplicate(kept, "The deploy script number 1 needs the staging flag set", "project")?.text).toBe("The deploy script number 1 needs the staging flag")
})

test("a correction that turns a kept rule around is a memory of its own, whatever the kept one's status", () => {
  for (const status of ["saved", "archived"] as const) {
    const kept = [entry("Always run the full test suite before a commit", { status }), entry("Usa siempre punto y coma en TypeScript", { status }), entry("Never use semicolons in TypeScript files", { status })]
    for (const turned of ["Never run the full test suite before a commit", "Do not run the full test suite before a commit", "Don't run the full test suite before a commit", "Nunca usar punto y coma en TypeScript", "Always use semicolons in TypeScript files"])
      expect(findNearDuplicate(kept, turned, "user")).toBeUndefined()
    expect(findNearDuplicate(kept, "Do not use semicolons in TypeScript files", "user")?.text).toBe("Never use semicolons in TypeScript files")
  }
})

test("the extractor gets the closest saved rules, bounded, and the prompt says not to repeat them", () => {
  const rules = [entry("Responde siempre en español"), entry("Use bun for tests"), entry("Lunch is at noon"), ...Array.from({ length: 30 }, (_, i) => entry(`Regla de despliegue número ${i} con un texto muy largo sobre el servidor `.repeat(5)))]
  const lines = closestMemories(rules, "user: despliega el servidor y responde en español")
  expect(lines.length).toBeLessThanOrEqual(10)
  expect(lines.join("").length).toBeLessThanOrEqual(800)
  expect(lines).toContain("Responde siempre en español")
  expect(lines).not.toContain("Lunch is at noon")
  const prompt = memoryExtractionPrompt("user: hola", false, ["Responde siempre en español"])
  expect(prompt).toContain("do not repeat these")
  expect(prompt).toContain("- Responde siempre en español")
  expect(prompt.endsWith("user: hola")).toBe(true)
  expect(memoryExtractionPrompt("user: hola")).not.toContain("Already saved")
})

test("a rule that names one known project is assigned to it; an ambiguous or unnamed one is not", () => {
  const dirs = ["/work/vorlen", "/work/kontrolog-studio", "/work/kontrolog-firmware", "/work/mend-autopilot"]
  expect(projectNamedIn("Vorlen se despliega con el script del VPS", dirs)).toBe("/work/vorlen")
  expect(projectNamedIn("Autopilot guarda sus kits en .mend", dirs)).toBe("/work/mend-autopilot")
  expect(projectNamedIn("Kontrolog usa Modbus", dirs)).toBeUndefined()
  expect(projectNamedIn("Responde siempre en español", dirs)).toBeUndefined()
})

const rows = (h: NativeHarness) => h.store.memories.list({ directory: h.project })

test("extraction refreshes a near-identical saved memory instead of adding another", async () => {
  const h = await boot({ dreamEligible: () => true, steps: [stop("a"), stop("b")], extractMemory: async () => [{ scope: "user", text: "Responder siempre en español", category: "preferences", quote: "From now on reply in Spanish" }] })
  all.push(h)
  const id = await openSession(h)
  await h.client.send({ type: "settings.set", patch: { memoryGenerate: true, memoryReviewEveryTurns: 2, memoryRequireApproval: false, memoryPolicies: { preferences: "auto" } } })
  await h.client.send({ type: "memory.add", scope: "user", text: "Responde siempre en español", category: "preferences" })
  const before = rows(h).find((row) => row.text === "Responde siempre en español")!
  await new Promise((resolve) => setTimeout(resolve, 5))
  await say(h, id, "From now on reply in Spanish")
  await say(h, id, "Show me the next step")
  await until(() => h.store.extraction.list().length === 0 && (h.store.memories.get(before.memoryId)?.updatedAt ?? 0) > before.updatedAt)
  expect(rows(h).filter((row) => /español/.test(row.text))).toHaveLength(1)
})

test("extraction saves a user rule that names a known project as that project's memory", async () => {
  const h = await boot({ dreamEligible: () => true, steps: [stop("a"), stop("b")], extractMemory: async () => [{ scope: "user", text: "Vorlen se despliega con el script del VPS", category: "commands", quote: "From now on deploy with the script" }] })
  all.push(h)
  const id = await openSession(h)
  await h.client.send({ type: "settings.set", patch: { memoryGenerate: true, memoryReviewEveryTurns: 2, memoryRequireApproval: false, memoryPolicies: { commands: "auto" } } })
  await h.client.send({ type: "memory.add", scope: "project", directory: "/work/vorlen", text: "Vorlen runs on the VPS", category: "commands" })
  await say(h, id, "From now on deploy with the script")
  await say(h, id, "Show me the next step")
  await until(() => h.store.memories.list({ directory: "/work/vorlen" }).some((row) => row.text.startsWith("Vorlen se despliega")))
  const row = h.store.memories.list({ directory: "/work/vorlen" }).find((item) => item.text.startsWith("Vorlen se despliega"))!
  expect(row).toMatchObject({ scope: "project", directory: "/work/vorlen" })
})
