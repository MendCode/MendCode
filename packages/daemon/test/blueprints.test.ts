import { afterEach, describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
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

  test("a chat that cannot hold a draft is not put to work from one either", async () => {
    const { h, sessionId } = await start([])
    const at = writeBlueprint({ directory: h.project, document: { ...idea, open: [] }, status: "draft" })
    const deps = { store: { meta: { set() {}, delete() {} }, sessionDirectory: () => h.project }, open: () => undefined, on: () => true, allowed: () => false, permission: () => "plan", actorFor: () => ({ snapshot: () => ({}) }), setMode: async () => { throw new Error("changed its permission") } }
    const caller = { folder: () => h.project, away: false, submit: async () => { throw new Error("sent a request") } }
    for (const action of ["plan", "build", "start", "resume"] as const) expect(await runBlueprintCommand(deps as never, caller as never, { type: "blueprint.act", sessionId, action, path: at } as never)).toMatchObject({ ok: false, message: expect.stringContaining("cannot hold a draft") })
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
      open: () => ({ previous: "full", path: at }), on: () => true, allowed: () => true, permission: () => mode, actorFor: () => ({ snapshot: () => ({}) }), setMode: async (_id: string, next: string) => { mode = next; if (next !== "plan") record = undefined },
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
