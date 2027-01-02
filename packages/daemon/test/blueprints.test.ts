import { READ_ONLY_RUN_REFUSAL } from "../../engine-native/src/plan-tools"
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import * as fs from "node:fs"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, appendFileSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import type { BlueprintDocument, BlueprintList, SessionId } from "@mendcode/protocol"
import { blueprintMarkdown, listBlueprints, markBlueprint, parseBlueprint, readBlueprint, writeBlueprint } from "../src/blueprint-draft"
import { runBlueprintCommand } from "../src/blueprint-commands"
import { blueprintRequest } from "../src/blueprint-request"
import { blueprintTool } from "../src/blueprint-tool"
import { boot, callTool, openSession, say, stop, until, type NativeHarness, type Step } from "./native-harness"

const all: NativeHarness[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const h of all.splice(0).reverse()) await h.cleanup()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const folder = () => { const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "mend-blueprint-"))); dirs.push(dir); return dir }

const idea: BlueprintDocument = { title: "Avisos de precio", idea: "Avisar cuando baja un precio.", decided: ["Por correo"], open: ["¿Cada cuánto se revisa?"], dropped: [{ what: "SMS", why: "cuesta por mensaje" }] }

describe("what opens a draft", () => {
  test("a direct request to think an idea through, in Spanish or English", () => {
    for (const text of ["quiero pensar una idea", "Hola, quiero pensar una idea para la tienda", "¿Podemos pensar una nueva idea?", "ayúdame a aterrizar esta idea: avisos", "vamos a darle vueltas a una idea", "pensemos juntos una idea", "Tengo una idea", "tengo una idea y quiero pensarla contigo", "I want to think through an idea", "Let's think out an idea", "ok, help me brainstorm an idea", "Can we talk through this idea?", "I have an idea.", "I have a new idea, let's think it through"]) expect([text, blueprintRequest(text)]).toEqual([text, true])
  })
  test("not a mention, a refusal, nor an idea that asks for work", () => {
    for (const text of ["", "no quiero pensar una idea", "tengo una idea: agrega un botón", "I have an idea: add a button", "qué idea tan buena", "what did we think of that idea?", "haz un plan", "fix the tests", "I don't want to think through an idea", "explica: quiero pensar una idea", `tengo una idea${" ".repeat(400)}y agrega un botón`]) expect([text, blueprintRequest(text)]).toEqual([text, false])
  })
})

describe("the document", () => {
  test("reads back what it wrote, also with text that looks like its own headings", () => {
    const document = { ...idea, idea: "# not a title\n---\nsecond line\n  ## Decided\n    # a comment\n\\# literal\n  \\\\--- two" }
    expect(parseBlueprint(blueprintMarkdown({ document, status: "planned", sessionId: "ses_1" }))).toEqual({ document, status: "planned", sessionId: "ses_1" })
  })
  test("a file edited by hand never throws and keeps its text", () => {
    expect(parseBlueprint("just words")).toEqual({ document: { title: "", idea: "just words", decided: [], open: [], dropped: [] }, status: "draft" })
    expect(parseBlueprint("# A\n\n## Dropped\n* B\n").document.dropped).toEqual([{ what: "B", why: "" }])
  })
  test("what a person wrote by hand counts as it reads, and saving or marking the draft keeps the rest", () => {
    const directory = folder()
    const at = ".mendcode/specs/by-hand", file = path.join(directory, at, "idea.md")
    const text = "---\nstatus: draft\nowner: me\n---\n\n# By hand\n\nThe idea.\n\n## Decided\n\n- One\n  goes on\n\n## Left to decide\n\n1. How often?\n\nAnd who pays?\n\n## Links\n\nSee the wiki.\n"
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, text)
    expect(readBlueprint(directory, at)).toMatchObject({ idea: "The idea.", decided: ["One goes on"], open: ["How often?", "And who pays?"] })
    markBlueprint({ directory, path: at, status: "planned", sessionId: "ses_1" })
    expect(readFileSync(file, "utf8")).toBe(text.replace("status: draft\n", "status: planned\nsession: ses_1\n"))
    writeBlueprint({ directory, path: at, document: idea, status: "draft" })
    expect(readFileSync(file, "utf8")).toContain("owner: me")
    expect(readFileSync(file, "utf8")).toContain("## Links\n\nSee the wiki.")
    expect(readBlueprint(directory, at)).toMatchObject(idea)
  })
  test("a heading inside a section never hides what is under it", () => {
    const read = (text: string) => parseBlueprint(`# A\n\n${text}`).document
    expect(read("## Left to decide\n\n### Deployment\n- Which region?\n- Who pays?\n\n### How often?\n\n## Links\n- a link\n")).toMatchObject({ open: ["Deployment: Which region?", "Deployment: Who pays?", "How often?"] })
    expect(read("### Left to decide:\n- One?\n## Decided\n- Two\n")).toMatchObject({ open: ["One?"], decided: ["Two"] })
    expect(read("  ## Left to decide\n- Which region?\n   ### Cost\n- Who pays?\n ## Decided\n- Two\n")).toMatchObject({ idea: "", open: ["Which region?", "Cost: Who pays?"], decided: ["Two"] })
    // Four spaces or a tab make it code: it closes no section, so the question after it is still open.
    for (const code of ["    ", "\t"]) {
      const { open, decided } = read(`## Left to decide\n\n${code}## Decided\n\n- Who pays?\n`)
      expect({ last: open.at(-1), decided }).toEqual({ last: "Who pays?", decided: [] })
    }
  })
  test("two ideas with one title get a folder each, and saving again keeps the folder", () => {
    const directory = folder()
    const first = writeBlueprint({ directory, document: idea, status: "draft" })
    expect(first).toBe(".mendcode/specs/avisos-de-precio")
    expect(writeBlueprint({ directory, document: idea, status: "draft" })).toBe(`${first}-2`)
    expect(writeBlueprint({ directory, path: first, document: { ...idea, title: "Otro" }, status: "draft" })).toBe(first)
    expect(readBlueprint(directory, first)?.title).toBe("Otro")
    mkdirSync(path.join(directory, ".mendcode/specs/a-spec"))
    writeFileSync(path.join(directory, ".mendcode/specs/a-spec/tasks.md"), "- [ ] x")
    expect(listBlueprints(directory).map((entry) => entry.path).sort()).toEqual([first, `${first}-2`])
  })
  test("never reads or writes outside the project", () => {
    const directory = folder(), other = folder()
    for (const at of ["../x", ".mendcode/specs/../../x", ".mendcode/specs/", "src"]) expect(() => writeBlueprint({ directory, path: at, document: idea, status: "draft" })).toThrow()
    mkdirSync(path.join(directory, ".mendcode"))
    symlinkSync(other, path.join(directory, ".mendcode/specs"))
    expect(() => writeBlueprint({ directory, document: idea, status: "draft" })).toThrow("link")
    expect(listBlueprints(directory)).toEqual([])
  })
})

async function start(steps: Step[], tier: "balanced" | "minimalist" = "balanced") {
  const h = await boot({ extraTools: [blueprintTool], steps })
  all.push(h)
  await h.client.send({ type: "settings.set", patch: { tier } })
  h.requests.length = 0
  return { h, sessionId: await openSession(h) }
}
const listOf = async (h: NativeHarness, sessionId: SessionId) => {
  const reply = await h.client.send({ type: "blueprint.list", sessionId })
  if (!reply.ok) throw new Error(reply.error.message)
  return reply.result as unknown as BlueprintList
}
const act = (h: NativeHarness, sessionId: SessionId, action: "start" | "resume" | "close" | "plan" | "build", at?: string) => h.client.send({ type: "blueprint.act", sessionId, action, ...(at ? { path: at } : {}) })
const modeOf = (h: NativeHarness, sessionId: SessionId) => h.store.permissionModeOf(sessionId)
const tools = (h: NativeHarness, index: number) => h.requests[index]!.tools.map((tool) => tool.name)

describe("a chat that thinks an idea through", () => {
  test("asked for in words: the first answer already has the tool, the document is written and nothing else can be", async () => {
    const { h, sessionId } = await start([
      callTool("blueprint", idea), callTool("write", { path: "built.txt", content: "x" }), callTool("shell", { command: "touch built.txt" }), stop("¿Cada cuánto?"),
      stop("Vale."),
    ])
    await say(h, sessionId, "quiero pensar una idea: avisos de precio")
    expect(tools(h, 0)).toContain("blueprint")
    expect(tools(h, 0)).not.toContain("plan_submit")
    expect(h.requests[0]!.system).toContain("thinking an idea through")
    expect(h.requests[0]!.system).not.toContain("Report-only")
    expect(existsSync(path.join(h.project, "built.txt"))).toBe(false)
    expect(modeOf(h, sessionId)).toBe("plan")
    const list = await listOf(h, sessionId)
    expect(list.draft?.blueprint).toMatchObject({ ...idea, status: "draft", sessionId, path: ".mendcode/specs/avisos-de-precio" })
    // "I like it" is an answer, not a request to build.
    await say(h, sessionId, "dale, me gusta")
    expect(modeOf(h, sessionId)).toBe("plan")
    expect(tools(h, h.requests.length - 1)).toContain("blueprint")
  })

  test("a chat that did not ask, or a tier without it, sends nothing of it", async () => {
    const plain = await start([stop("ok")])
    await say(plain.h, plain.sessionId, "fix the tests")
    expect(tools(plain.h, 0)).not.toContain("blueprint")
    expect(modeOf(plain.h, plain.sessionId)).toBe("full")
    const small = await start([stop("ok")], "minimalist")
    await say(small.h, small.sessionId, "quiero pensar una idea")
    expect(tools(small.h, 0)).not.toContain("blueprint")
    expect(modeOf(small.h, small.sessionId)).toBe("full")
    expect((await act(small.h, small.sessionId, "start")).ok).toBe(false)
  })

  test("closing puts the chat back and keeps the document; resuming goes on with it in another chat", async () => {
    const { h, sessionId } = await start([callTool("blueprint", idea), stop("a"), stop("b"), callTool("blueprint", { ...idea, open: [] }), stop("c")])
    await say(h, sessionId, "I want to think through an idea")
    expect((await act(h, sessionId, "close")).ok).toBe(true)
    expect(modeOf(h, sessionId)).toBe("full")
    expect((await listOf(h, sessionId)).draft).toBeUndefined()
    await say(h, sessionId, "now fix the tests")
    expect(tools(h, h.requests.length - 1)).not.toContain("blueprint")
    const other = await openSession(h, "ask")
    const at = (await listOf(h, other)).blueprints![0]!.path
    expect((await act(h, other, "resume", at)).ok).toBe(true)
    await say(h, other, "sigamos")
    expect(h.requests.at(-1)!.system).toContain(`${at}/idea.md`)
    expect((await listOf(h, other)).blueprints!.map((entry) => [entry.path, entry.open.length, entry.sessionId])).toEqual([[at, 0, other]])
    await act(h, other, "close")
    expect(modeOf(h, other)).toBe("ask")
  })

  test("leaving plan mode by hand ends the draft, and coming back is only plan mode", async () => {
    const { h, sessionId } = await start([callTool("blueprint", idea), stop("a"), stop("b")])
    await say(h, sessionId, "I have an idea")
    await h.client.send({ type: "session.permission.set", sessionId, mode: "edits" })
    await h.client.send({ type: "session.permission.set", sessionId, mode: "plan" })
    expect((await listOf(h, sessionId)).draft).toBeUndefined()
    await say(h, sessionId, "plan the login")
    expect(tools(h, h.requests.length - 1)).not.toContain("blueprint")
  })

  test("the agent picker leaving plan mode ends the draft too", async () => {
    const { h, sessionId } = await start([callTool("blueprint", idea), stop("a")])
    await say(h, sessionId, "I have an idea")
    await h.client.send({ type: "session.agent.set", sessionId, agent: "build" })
    await h.client.send({ type: "session.agent.set", sessionId, agent: "plan" })
    expect(modeOf(h, sessionId)).toBe("plan")
    expect((await listOf(h, sessionId)).draft).toBeUndefined()
  })

  test("turning Blueprints off ends an open draft: no tool, no instructions, and it does not come back", async () => {
    const { h, sessionId } = await start([callTool("blueprint", idea), stop("a"), stop("b")])
    await say(h, sessionId, "I have an idea")
    await h.client.send({ type: "settings.set", patch: { tier: "minimalist" } })
    expect((await listOf(h, sessionId)).draft).toBeUndefined()
    // On again at once, with no message in between: it had ended.
    await h.client.send({ type: "settings.set", patch: { tier: "balanced" } })
    expect((await listOf(h, sessionId)).draft).toBeUndefined()
    await h.client.send({ type: "settings.set", patch: { tier: "minimalist" } })
    await say(h, sessionId, "go on")
    expect(tools(h, h.requests.length - 1)).not.toContain("blueprint")
    expect(h.requests.at(-1)!.system).not.toContain("thinking an idea through")
    expect(modeOf(h, sessionId)).toBe("plan")
    await h.client.send({ type: "settings.set", patch: { tier: "balanced" } })
    expect((await listOf(h, sessionId)).draft).toBeUndefined()
  })

  test("tools that count as reading and still change something are refused", async () => {
    const { h, sessionId } = await start([callTool("shell_kill", { id: "bg_1" }), callTool("blueprint", idea), stop("a")])
    await say(h, sessionId, "I have an idea")
    expect(h.requests.every((request) => !request.tools.some((tool) => tool.name === "shell_kill"))).toBe(true)
    expect(JSON.stringify(h.requests[1]!.messages)).not.toContain("unknown task")
  })

  test("no sub-agent is started or cancelled while the idea is thought through", async () => {
    const { h, sessionId } = await start([callTool("tool_search", { query: "select:task,task_status" }), callTool("task_status", { action: "cancel", task_id: "ses_none" }), stop("a")])
    await say(h, sessionId, "I have an idea")
    expect(h.requests.every((request) => !request.tools.some((tool) => tool.name === "task"))).toBe(true)
    expect(JSON.stringify(h.requests[2]!.messages)).toContain(READ_ONLY_RUN_REFUSAL)
  })

  test("a chat that cannot hold a draft is not put to work from one either", async () => {
    const { h, sessionId } = await start([])
    const at = writeBlueprint({ directory: h.project, document: { ...idea, open: [] }, status: "draft" })
    const deps = { store: { meta: { set() {}, delete() {} }, sessionDirectory: () => h.project }, open: () => undefined, on: () => true, allowed: () => false, permission: () => "plan", actorFor: () => ({ snapshot: () => ({}) }), setMode: async () => { throw new Error("changed its permission") } }
    const caller = { folder: () => h.project, away: false, submit: async () => { throw new Error("sent a request") } }
    for (const action of ["plan", "build", "start", "resume"] as const) expect(await runBlueprintCommand(deps as never, caller as never, { type: "blueprint.act", sessionId, action, path: at } as never)).toMatchObject({ ok: false, message: expect.stringContaining("cannot hold a draft") })
  })

  test("a finished draft is planned or built without the tool that saves drafts, by its holder only", async () => {
    const { h, sessionId } = await start([])
    const at = writeBlueprint({ directory: h.project, document: { ...idea, open: [] }, status: "draft" })
    let sent = 0, holder: string | undefined
    const deps = {
      store: { meta: { set() {}, delete() {} }, sessionDirectory: () => h.project },
      open: (id: string) => id === holder ? { path: at } : undefined, on: () => true, allowed: () => true, canSave: () => false, permission: () => "ask", actorFor: () => ({ snapshot: () => ({}) }), setMode: async () => {}, start: async () => { throw new Error("opened a draft") },
    }
    const caller = { folder: () => h.project, away: false, submit: async () => { sent++; return { ok: true } } }
    const run = (action: string) => runBlueprintCommand(deps as never, caller as never, { type: "blueprint.act", sessionId, action, path: at } as never)
    for (const action of ["start", "resume"]) expect(await run(action)).toMatchObject({ ok: false, message: expect.stringContaining("cannot save a draft") })
    expect(await run("plan")).toEqual({ ok: true })
    expect(await run("build")).toEqual({ ok: true })
    holder = writeBlueprint({ directory: h.project, path: at, document: { ...idea, open: [] }, status: "draft", sessionId: "ses_other" as never }) && "ses_other"
    expect(await run("build")).toMatchObject({ ok: false, message: expect.stringContaining("another chat holds this draft") })
    expect(sent).toBe(2)
  })

  test("a Build that fails leaves the draft open, the chat read-only and the document as it was", async () => {
    const { h, sessionId } = await start([callTool("blueprint", { ...idea, open: [] }), stop("a")])
    await say(h, sessionId, "I have an idea")
    const at = (await listOf(h, sessionId)).draft!.blueprint!.path, file = path.join(h.project, at, "idea.md"), before = readFileSync(file, "utf8")
    chmodSync(path.dirname(file), 0o500)
    try { expect((await act(h, sessionId, "build")).ok).toBe(false) } finally { chmodSync(path.dirname(file), 0o700) }
    expect(modeOf(h, sessionId)).toBe("plan")
    expect((await listOf(h, sessionId)).draft?.blueprint?.path).toBe(at)
    // Refused by the chat itself, after the permission had changed.
    let mode = "plan", record: string | undefined = "{}"
    const deps = {
      store: { meta: { set: (_key: string, value: string) => { record = value }, delete: () => { record = undefined } }, sessionDirectory: () => h.project },
      open: () => ({ previous: "full", path: at }), on: () => true, allowed: () => true, canSave: () => true, permission: () => mode, actorFor: () => ({ snapshot: () => ({}) }), setMode: async (_id: string, next: string) => { mode = next; if (next !== "plan") record = undefined },
    }
    const caller = { folder: () => h.project, away: false, submit: async () => (expect(mode).toBe("full"), { ok: false, code: "busy", message: "no" }) }
    expect(await runBlueprintCommand(deps as never, caller as never, { type: "blueprint.act", sessionId, action: "build" } as never)).toMatchObject({ ok: false, code: "busy" })
    expect([mode, JSON.parse(record!)]).toEqual(["plan", { previous: "full", path: at }])
    expect(readFileSync(file, "utf8")).toBe(before)
  })

  test("Build waits until nothing is left to decide, then the chat builds with the access it had", async () => {
    const { h, sessionId } = await start([callTool("blueprint", idea), stop("a"), callTool("blueprint", { ...idea, open: [] }), stop("b"), callTool("write", { path: "built.txt", content: "x" }), stop("done")])
    await say(h, sessionId, "I have an idea")
    const early = await act(h, sessionId, "build")
    expect(early.ok ? "" : early.error.message).toContain("1 left to decide")
    expect(modeOf(h, sessionId)).toBe("plan")
    await say(h, sessionId, "every hour")
    expect((await act(h, sessionId, "build")).ok).toBe(true)
    await until(() => existsSync(path.join(h.project, "built.txt")))
    expect(modeOf(h, sessionId)).toBe("full")
    expect((await listOf(h, sessionId)).blueprints![0]!.status).toBe("building")
    expect(readFileSync(path.join(h.project, ".mendcode/specs/avisos-de-precio/idea.md"), "utf8")).toContain("status: building")
  })

  test("Make a plan stays read-only and gets planning's own tools", async () => {
    const { h, sessionId } = await start([callTool("blueprint", { ...idea, open: [] }), stop("a"), stop("Which database do you use?")])
    await say(h, sessionId, "I have an idea")
    const turns = h.store.turns.list(sessionId).length
    expect((await act(h, sessionId, "plan")).ok).toBe(true)
    await until(() => h.store.turns.list(sessionId).filter((turn) => turn.status !== "running").length > turns)
    expect(modeOf(h, sessionId)).toBe("plan")
    expect(tools(h, h.requests.length - 1)).not.toContain("blueprint")
    expect(tools(h, h.requests.length - 1)).toContain("plan_submit")
    expect((await listOf(h, sessionId)).blueprints![0]!.status).toBe("planned")
  })
})

describe("a draft's limits", () => {
  const gate = () => { let open!: () => void; const passed = new Promise<void>((resolve) => { open = resolve }); return { open, passed } }
  const send = (h: NativeHarness, sessionId: SessionId, text: string) => h.client.send({ type: "user.submit", sessionId, text, attachments: [] })
  const ended = (h: NativeHarness, sessionId: SessionId, turns: number) => until(() => h.store.turns.list(sessionId).filter((turn) => turn.status !== "running").length >= turns)

  test("closed while the answer runs, the chat reads only until it ends and then gets its access back", async () => {
    const wait = gate()
    const { h, sessionId } = await start([callTool("blueprint", idea), async () => { await wait.passed; return callTool("write", { path: "built.txt", content: "x" }) }, stop("a")])
    await send(h, sessionId, "I have an idea")
    await until(() => h.requests.length === 2)
    expect((await act(h, sessionId, "close")).ok).toBe(true)
    expect([modeOf(h, sessionId), (await listOf(h, sessionId)).draft]).toEqual(["plan", undefined])
    wait.open()
    await ended(h, sessionId, 1)
    await until(() => modeOf(h, sessionId) === "full")
    expect(existsSync(path.join(h.project, "built.txt"))).toBe(false)
  })

  test("a chat whose draft was resumed elsewhere no longer writes over it", async () => {
    const { h, sessionId } = await start([callTool("blueprint", idea), stop("a"), callTool("blueprint", { ...idea, idea: "stale" }), stop("b")])
    await say(h, sessionId, "I have an idea")
    const at = (await listOf(h, sessionId)).draft!.blueprint!.path
    const other = await openSession(h)
    expect((await act(h, other, "resume", at)).ok).toBe(true)
    await say(h, sessionId, "go on")
    expect(readBlueprint(h.project, at)).toMatchObject({ idea: idea.idea, sessionId: other })
    // Resuming it here takes it back.
    expect((await act(h, sessionId, "resume", at)).ok).toBe(true)
    expect(readBlueprint(h.project, at)?.sessionId).toBe(sessionId)
  })

  test("a request queued while a turn runs waits for a turn of its own, which only reads", async () => {
    const wait = gate()
    const { h, sessionId } = await start([async () => { await wait.passed; return callTool("shell", { command: "true" }) }, stop("done"), stop("¿Qué idea?")])
    await send(h, sessionId, "run it")
    await until(() => h.requests.length === 1)
    await send(h, sessionId, "I want to think through an idea")
    wait.open()
    await ended(h, sessionId, 2)
    expect(modeOf(h, sessionId)).toBe("plan")
    expect(tools(h, 2)).toContain("blueprint")
  })

  test("the list stays inside what one reply may carry, newest first", async () => {
    const { h, sessionId } = await start([])
    for (let index = 0; index < 40; index++) writeBlueprint({ directory: h.project, document: { ...idea, title: `Idea ${index}`, idea: "x".repeat(8192) }, status: "draft" })
    const listed = (await listOf(h, sessionId)).blueprints!
    expect(listed.length).toBeGreaterThan(10)
    expect(Buffer.byteLength(JSON.stringify(listed))).toBeLessThan(220 * 1024)
  })
})

test("a save that could not be read back is refused and leaves the file as it was", () => {
  const directory = folder()
  const at = writeBlueprint({ directory, document: idea, status: "draft" })
  const file = path.join(directory, at, "idea.md")
  appendFileSync(file, `\n## Notes\n\n${"x".repeat(256 * 1024 - statSync(file).size - 20)}\n`)
  const before = readFileSync(file, "utf8")
  expect(() => writeBlueprint({ directory, path: at, document: { ...idea, idea: "y".repeat(500) }, status: "draft" })).toThrow("256 KiB")
  expect(readFileSync(file, "utf8")).toBe(before)
})

test("the list reads only the documents it returns, however many the project keeps", () => {
  const directory = folder()
  const paths = Array.from({ length: 110 }, (_, index) => writeBlueprint({ directory, document: { ...idea, title: `Idea ${index}` }, status: "draft" }))
  paths.forEach((at, index) => utimesSync(path.join(directory, at, "idea.md"), 1_000 + index, 1_000 + index))
  const reads = spyOn(fs, "readFileSync")
  try {
    const listed = listBlueprints(directory)
    expect(listed.map((entry) => entry.path)).toEqual(paths.slice(10).reverse())
    expect(reads.mock.calls.length).toBe(100)
  } finally { reads.mockRestore() }
})

describe("a draft another chat holds, a queue and a reply too big", () => {
  const gate = () => { let open!: () => void; const passed = new Promise<void>((resolve) => { open = resolve }); return { open, passed } }
  const send = (h: NativeHarness, sessionId: SessionId, text: string) => h.client.send({ type: "user.submit", sessionId, text, attachments: [] })
  const ended = (h: NativeHarness, sessionId: SessionId, turns: number) => until(() => h.store.turns.list(sessionId).filter((turn) => turn.status !== "running").length >= turns)
  const done = { ...idea, open: [] }

  test("neither button works from a chat the draft was taken from, nor on one another chat holds", async () => {
    const { h, sessionId } = await start([callTool("blueprint", done), stop("a")])
    await say(h, sessionId, "I have an idea")
    const at = (await listOf(h, sessionId)).draft!.blueprint!.path
    const other = await openSession(h)
    expect((await act(h, other, "resume", at)).ok).toBe(true)
    const third = await openSession(h)
    for (const chat of [sessionId, third]) for (const action of ["plan", "build"] as const) expect(await act(h, chat, action, at)).toMatchObject({ ok: false, error: { message: expect.stringContaining("another chat") } })
    expect(readBlueprint(h.project, at)).toMatchObject({ status: "draft", sessionId: other })
    // Once its chat has closed it, it is anyone's to build, as before.
    expect((await act(h, other, "close")).ok).toBe(true)
    expect((await act(h, third, "plan", at)).ok).toBe(true)
  })

  test("a queued request does not take the message behind it into its turn", async () => {
    const wait = gate()
    const { h, sessionId } = await start([async () => { await wait.passed; return callTool("shell", { command: "true" }) }, stop("done"), stop("¿Qué idea?"), stop("sure")])
    await send(h, sessionId, "run it")
    await until(() => h.requests.length === 1)
    await send(h, sessionId, "I want to think through an idea")
    await send(h, sessionId, "and this after it")
    wait.open()
    // The one behind still reaches the model, once the draft's turn answered.
    await until(() => h.requests.length === 4)
    await ended(h, sessionId, 2)
    expect(tools(h, 2)).toContain("blueprint")
    expect(modeOf(h, sessionId)).toBe("plan")
    expect(JSON.stringify(h.requests[2]!.messages)).not.toContain("and this after it")
  })

  test("the reply stays under the limit and says there is more", async () => {
    const { h, sessionId } = await start([])
    const small = writeBlueprint({ directory: h.project, document: { ...idea, title: "Small" }, status: "draft" })
    expect((await listOf(h, sessionId)) as { more?: boolean }).not.toHaveProperty("more")
    const big = writeBlueprint({ directory: h.project, document: { ...idea, title: "Big", idea: "x".repeat(250 * 1024) }, status: "draft" })
    const listed = await listOf(h, sessionId) as BlueprintList
    expect([listed.blueprints!.map((entry) => entry.path), listed.more]).toEqual([[small], true])
    expect((await act(h, sessionId, "resume", big)).ok).toBe(true)
    const open = await listOf(h, sessionId)
    expect([open.draft, open.more]).toEqual([{}, true])
  })

  test("a closed draft keeps its record until the chat has its access back", async () => {
    const wait = gate()
    const { h, sessionId } = await start([callTool("blueprint", idea), async () => { await wait.passed; return stop("a") }])
    await send(h, sessionId, "I have an idea")
    await until(() => h.requests.length === 2)
    expect((await act(h, sessionId, "close")).ok).toBe(true)
    const modes: string[] = []
    const remove = h.store.meta.delete.bind(h.store.meta)
    const deletes = spyOn(h.store.meta, "delete").mockImplementation((key: string) => { if (key.startsWith("blueprint.draft:")) modes.push(modeOf(h, sessionId)); return remove(key) })
    try {
      wait.open()
      await ended(h, sessionId, 1)
      await until(() => modes.length > 0)
      expect(modes[0]).toBe("full")
    } finally { deletes.mockRestore() }
  })
})
