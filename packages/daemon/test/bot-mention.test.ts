import { describe, expect, test } from "bun:test"
import { BOTS_NOTE, mentionsBots } from "../src/bot-mention"

const ids = ["default", "ada", "zoe"]

describe("a prompt about the user's bots", () => {
  test("the word bot, or a bot's name in any case and with its accents, is one", () => {
    for (const text of ["Which of my bots are working?", "¿Qué hace ese bot?", "what did ADA answer?", "dile a Zoé que pare", "ada, zoe"]) expect(mentionsBots(text, ids), text).toBe(true)
  })

  test("other work is not: no bots listed, a word that only contains one, code, a path, the root profile's name, an engine's notice", () => {
    expect(mentionsBots("Which of my bots are working?", [])).toBe(false)
    for (const text of ["", "fix the bottom bar", "robots.txt is missing", "rename `ada` here", "open src/bot/index.ts", "use the default model", "adapt the test"]) expect(mentionsBots(text, ids), text).toBe(false)
  })

  test("the line stays short and says that sending is the user's call", () => {
    expect(BOTS_NOTE.length).toBeLessThan(480)
    expect(BOTS_NOTE).toContain("only when the user asks")
  })
})
