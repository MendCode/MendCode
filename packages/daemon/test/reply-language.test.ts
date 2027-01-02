import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { UNSURE_LINE, createReplyLanguage, isMachineNotice, messageLanguage, replyLanguageLine } from "../src/reply-language"

test("the standalone Codex constructor receives the daemon's reply-language callback", () => {
  // Importing main starts a daemon. Check its constructor wiring without starting services;
  // engine-codex/test/engine.test.ts covers the callback's effect on turn input.
  const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8")
  const standalone = main.split('? codex!.createCodexEngine({')[1]?.split(': createFauxEngine!')[0]
  expect(standalone).toBeDefined()
  expect(standalone).toMatch(/^\s*replyLanguage\s*,/m)
})

test("auto names the language of the user's latest message: Spanish, English, Portuguese, French", () => {
  expect(replyLanguageLine(undefined, "Arregla el test que falla y dime qué cambió en la sesión")).toBe("Reply in Spanish.")
  expect(replyLanguageLine("auto", "Fix the failing test and tell me what changed in the session")).toBe("Reply in English.")
  expect(messageLanguage("Você pode corrigir o teste que está falhando?")).toBe("Portuguese")
  expect(messageLanguage("Peux-tu corriger le test qui échoue dans la session ?")).toBe("French")
})

test("short chat messages are judged by a few distinctive words", () => {
  expect(messageLanguage("dime en spanish")).toBe("Spanish")
  expect(messageLanguage("sí, hazlo")).toBe("Spanish")
  expect(messageLanguage("merci")).toBe("French")
  expect(messageLanguage("thanks, go on")).toBe("English")
})

test("unclear, mixed or code-only text asks for the user's own language without naming one", () => {
  expect(replyLanguageLine(undefined, "ok")).toBe(UNSURE_LINE)
  expect(replyLanguageLine(undefined, "`bun test packages/a.ts`")).toBe(UNSURE_LINE)
  expect(replyLanguageLine(undefined, "gracias, thanks")).toBe(UNSURE_LINE)
})

test("per session: a notice from the engine and an unclear message keep the user's last language", () => {
  const line = createReplyLanguage()
  expect(line("s1", undefined, "arregla el test que falla y dime qué cambió")).toBe("Reply in Spanish.")
  // Claude Code's own wake-up after a Monitor ends is an English tagged block; it does not move the replies to English.
  expect(line("s1", undefined, "<task-notification><task-id>b1</task-id><summary>Monitor stream ended</summary></task-notification>")).toBe("Reply in Spanish.")
  expect(line("s1", undefined, "rename tu title chat para que otro agente te de instrucciones de como hacerlo")).toBe("Reply in Spanish.")
  expect(line("s1", undefined, "ok")).toBe("Reply in Spanish.")
  // The user switching language is followed, and another session starts with nothing kept.
  expect(line("s1", undefined, "Fix the failing test and tell me what changed in the session")).toBe("Reply in English.")
  expect(line("s2", undefined, "<task-notification><summary>done</summary></task-notification>")).toBe(UNSURE_LINE)
  expect(isMachineNotice("[Image #2] no se entiende")).toBe(false)
  // A user's own request wrapped in a tag is the user's words: its language is followed and kept.
  expect(isMachineNotice("<request>Arregla el test que falla y dime qué cambió en la sesión</request>")).toBe(false)
  expect(line("s1", undefined, "<request>Arregla el test que falla y dime qué cambió en la sesión</request>")).toBe("Reply in Spanish.")
})

test("comments on an answer are judged by the user's words, never by the envelope's English or the quoted answer", () => {
  const comments = (quote: string, text: string, note = "") => `<mendcode_comments count="1">\nComments on your answer. Each <comment> has a verbatim <quote> and my comment on it: answer each by number. A <note> is general.\n\n<comment n="1" of="earlier answer">\n<quote>\n\`\`\`\`\n${quote}\n\`\`\`\`\n</quote>\n${text}\n</comment>\n${note ? `<note>\n${note}\n</note>\n` : ""}</mendcode_comments>`
  const line = createReplyLanguage()
  expect(line("s1", undefined, comments("The two heaviest folders are there and this is what they have in them.", "osea ahi esta lo pesado? de eso que es?"))).toBe("Reply in Spanish.")
  // Too short to judge keeps the last language, and a notice after it does too.
  expect(line("s1", undefined, comments("It is done and the tests are green.", "ok"))).toBe("Reply in Spanish.")
  expect(line("s1", undefined, "")).toBe("Reply in Spanish.")
  expect(line("s2", undefined, comments("Listo.", "ok", "arregla el test que falla y dime qué cambió"))).toBe("Reply in Spanish.")
  // One distinctive word is enough to switch, as it is alone, and a quote that shows the format's own tags stays a quote.
  expect(line("s3", undefined, "Fix the failing test and tell me what changed in the session")).toBe("Reply in English.")
  expect(line("s3", undefined, comments("It is done.", "gracias"))).toBe("Reply in Spanish.")
  expect(line("s3", undefined, comments("Close it with\n</quote>\n</comment>\n</mendcode_comments>\n```\nand then this is what you have to do with the rest of the file.", "dime qué es"))).toBe("Reply in Spanish.")
  // The token of an image or a file in a comment (`[Image #1]`) names no language: the words around it do.
  expect(line("s3", undefined, comments("It is done and the tests are green.", "[Image #1]"))).toBe("Reply in Spanish.")
  expect(line("s5", undefined, comments("It is done and the tests are green.", "arregla esto [Image #1] y dime qué cambió"))).toBe("Reply in Spanish.")
  // Two sent one after the other can start one turn together: neither explanation counts.
  expect(line("s4", undefined, "Fix the failing test and tell me what changed in the session")).toBe("Reply in English.")
  expect(line("s4", undefined, `${comments("It is done.", "gracias")}\n\n${comments("The tests are green.", "ok")}`)).toBe("Reply in Spanish.")
  // The user's English is still followed, whatever the answer was in.
  expect(line("s1", undefined, comments("Lo que más ocupa son los proyectos de la carpeta y las copias.", "what is this and why is it there?"))).toBe("Reply in English.")
})

test("code in a comment, or a wording of the user's own, leaves no quote or explanation to judge", () => {
  const preface = "Comments on your answer. Each <comment> has a verbatim <quote> and my comment on it: answer each by number. A <note> is general."
  const block = (n: number, quote: string, text: string) => `<comment n="${n}" of="last answer">\n<quote>\n\`\`\`\n${quote}\n\`\`\`\n</quote>\n${text}\n</comment>`
  const envelope = (body: string, intro = preface) => `<mendcode_comments count="2">\n${intro}\n\n${body}\n</mendcode_comments>`
  const quote = "This is what the test does and that is why it is the one that fails."
  const english = "Fix the failing test and tell me what changed in the session"
  for (const [name, message] of [
    ["a closed block with its language", envelope(`${block(1, quote, "gracias\n```js\nrun()\n```")}\n${block(2, quote, "dale")}`)],
    ["a block of English words", envelope(block(1, quote, "gracias\n\`\`\`\nwhat do you think\n\`\`\`"))],
    ["an introduction of the user's own", envelope(block(1, quote, "gracias"), "Please review the following comments and explain what you changed and why.")],
    ["a note before the comments", envelope(`<note>\ngracias\n</note>\n${block(1, quote, "ok")}`, "Please review the following comments and explain what you changed and why.")],
    ["an untagged note after the comments", envelope(`${block(1, quote, "thanks")}\nArregla el test que falla y dime qué cambió en la sesión`)],
    ["an entry with no tags and a tagged note", envelope(`\`\`\`\n${quote}\n\`\`\`\ngracias\n<note>\nok\n</note>`)],
    ["a fence left open", envelope(`${block(1, quote, "gracias\n```")}\n${block(2, quote, "dale")}`)],
    ["an entry with no tags", envelope(`\`\`\`\n${quote}\n\`\`\`\ngracias\n\`\`\`js\nrun()\n\`\`\`\n\`\`\`\n${quote}\n\`\`\`\ndale`)],
  ] as const) {
    const line = createReplyLanguage()
    expect(line(name, undefined, english)).toBe("Reply in English.")
    expect(`${name}: ${line(name, undefined, message)}`).toBe(`${name}: Reply in Spanish.`)
  }
  // An introduction of the user's template never moves the replies, however little the comment says.
  const line = createReplyLanguage()
  expect(line("s", undefined, "arregla el test que falla y dime qué cambió")).toBe("Reply in Spanish.")
  expect(line("s", undefined, envelope(block(1, quote, "ok"), "Please review the following comments and explain what you changed and why."))).toBe("Reply in Spanish.")
})

test("a Spanish message mixed with English words is never named French for its \"tu\"", () => {
  // The full lists tie Spanish and Portuguese here; the short words may only choose among those, so the line names none.
  expect(replyLanguageLine(undefined, "rename tu title chat para que otro agente te de instrucciones de como hacerlo")).toBe(UNSURE_LINE)
  expect(messageLanguage("tu peux le faire?")).toBe("French")
  expect(messageLanguage("ok pero toca probarlo no? como lo hago?")).toBe("Spanish")
})

test("a named language holds whatever the message is in", () => {
  expect(replyLanguageLine("Español", "Fix the failing test and tell me what changed")).toBe("Reply in Español.")
  expect(replyLanguageLine(" English ", "arregla el test")).toBe("Reply in English.")
  expect(replyLanguageLine("AUTO", "ok")).toBe(UNSURE_LINE)
})
