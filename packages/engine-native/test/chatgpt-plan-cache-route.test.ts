import { describe, expect, test } from "bun:test"
import { CHATGPT_PLAN_ROUTE, CHATGPT_PLAN_UNSUPPORTED } from "../src/chatgpt-auth"
import { memoryBlock } from "../src/memory"
import { MEMORY_BLOCK_HEAD, splitSystem } from "../src/system-split"
import { CONVERSATION, lineageReport, recordLineage } from "./prefix-harness"

/**
 * A Sign in with ChatGPT login (api.openai.com/v1 against the plan) reads the prompt cache only for requests that carry the `session_id`
 * routing header: without it even a request identical to the one before read nothing, and a long chat was billed almost all uncached.
 * Every call of a turn, and of the next turn, must go out on one route with a body that only appends to the previous one.
 */
describe("Sign in with ChatGPT: one cache route for the whole conversation", () => {
  for (const promptCache of ["legacy", "smart"] as const) {
    test(`${promptCache}: every call of a turn and of the next turn carries the same session_id header as its prompt_cache_key`, async () => {
      const calls = await recordLineage({ adapter: "responses", turns: CONVERSATION, promptCache, responses: CHATGPT_PLAN_ROUTE })
      expect(calls).toHaveLength(5)
      const route = calls[0]!.headers.session_id
      expect(route).toBeTruthy()
      for (const call of calls) {
        expect(call.headers.session_id, `turn ${call.turn} step ${call.step}`).toBe(route)
        expect(call.body.prompt_cache_key, `turn ${call.turn} step ${call.step}`).toBe(route)
      }
    })

    test(`${promptCache}: each request repeats the whole previous one and sends no field the route refuses`, async () => {
      const calls = await recordLineage({ adapter: "responses", turns: CONVERSATION, promptCache, responses: CHATGPT_PLAN_ROUTE })
      for (const entry of lineageReport("responses", calls)) expect(entry, `${entry.from}→${entry.to}`).toMatchObject({ share: 1, firstDifference: "none" })
      for (const call of calls) for (const field of CHATGPT_PLAN_UNSUPPORTED) expect(call.body, field).not.toHaveProperty(field)
    })
  }

  test("the stable system prompt is the first input message and only the memory chosen per prompt stays in instructions", async () => {
    const memoryFor = (prompt: string) => `${MEMORY_BLOCK_HEAD}\n- [project] ${prompt.includes("test") ? "Tests run with bun test" : "Pagination lives in src/paginate.ts"}\n</mendcode_memory>`
    const calls = await recordLineage({
      adapter: "responses", turns: CONVERSATION, responses: CHATGPT_PLAN_ROUTE,
      system: (_cwd, context) => `You are a coding agent.\n\nProject rules: plain commits.\n\n${memoryFor(context?.prompt ?? "")}`,
    })
    expect(calls).toHaveLength(5)
    for (const call of calls) {
      expect(call.body.input[0]).toEqual({ role: "developer", content: [{ type: "input_text", text: "You are a coding agent.\n\nProject rules: plain commits." }] })
      expect(call.body.instructions).toStartWith(MEMORY_BLOCK_HEAD)
    }
    // The memory changes with the second turn's prompt; the conversation before it is still sent unchanged, so the cache keeps it.
    expect(calls[3]!.body.instructions).not.toBe(calls[2]!.body.instructions)
    for (let index = 1; index < calls.length; index++) {
      const before = calls[index - 1]!.body.input as unknown[], now = calls[index]!.body.input as unknown[]
      expect(JSON.stringify(now.slice(0, before.length)), `call ${index}`).toBe(JSON.stringify(before))
      expect(JSON.stringify(calls[index]!.body.tools)).toBe(JSON.stringify(calls[0]!.body.tools))
    }
  })

  test("splitSystem cuts at the memory block and keeps a prompt without one whole", () => {
    expect(splitSystem("Base.")).toEqual({ stable: "Base.", chosen: "" })
    expect(splitSystem(`Base.\n\n${MEMORY_BLOCK_HEAD}\n- [user] x\n</mendcode_memory>\n\nPlan mode.`)).toEqual({ stable: "Base.", chosen: `${MEMORY_BLOCK_HEAD}\n- [user] x\n</mendcode_memory>\n\nPlan mode.` })
    expect(memoryBlock([{ memoryId: "m1", scope: "user", text: "x", status: "saved", source: "user", createdAt: 0, updatedAt: 0 } as never])).toStartWith(MEMORY_BLOCK_HEAD)
  })

  test("a cache turned off sends neither the key nor the routing header", async () => {
    const calls = await recordLineage({ adapter: "responses", turns: CONVERSATION, promptCache: "off", responses: CHATGPT_PLAN_ROUTE })
    for (const call of calls) {
      expect(call.headers.session_id).toBeUndefined()
      expect(call.body.prompt_cache_key).toBeUndefined()
    }
  })
})
