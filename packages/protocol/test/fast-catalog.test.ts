import { expect, test } from "bun:test"
import { fastFor, taskMode } from "../src/model-lookup"

test("only GPT and Codex family ids qualify on OpenAI routes", () => {
  for (const id of ["openai:claude-opus", "openai:other", "gptish", "vendor:gpt-5"]) expect(fastFor({ fastGpt: true }, { id, provider: "openai" })).toBe(false)
  expect(fastFor({ fastGpt: true }, { id: "codex:unknown", engine: "codex" })).toBe(false)
  expect(fastFor({ fastGpt: true }, { id: "codex:gpt-5", engine: "codex" })).toBe(true)
})

test("Codex task launch is not a priority receipt", () => {
  expect(taskMode({ model: "codex:gpt-5", engine: "codex", fast: true })).toContain("rápido pedido, sin confirmar")
})
