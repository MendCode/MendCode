import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { workflowApprovalLine } from "@mendcode/protocol"
import { createSessionApi } from "../src/extensions/session-api"
import type { ExtensionRecord } from "../src/extensions/types"
import { approvesInPlainWords, optsIntoUserApproval, savedScriptSource, unnamedIrreversible, userApprovalFor } from "../src/user-approval"
import { plainWordsApproval, setUserApprovalSource, workflowScriptTool } from "../src/workflow-tools"

const script = (body: string, optIn = true) => `export const meta = { name: "ship", description: "ship it", ${optIn ? "userApproval: true," : ""} budget: { agents: 3 } }\n${body}`
const message = (text: string) => ({ id: "msg_1", text, at: 1 })
afterEach(() => setUserApprovalSource(undefined))

describe("approval in plain words", () => {
  test("clear approvals pass, questions, negations, doubt and long text do not", () => {
    for (const text of ["apruebo; al terminar sube el PR", "Aprobado", "approved, go ahead", "luz verde", "LGTM", "Apruebo."]) expect(approvesInPlainWords(text)).toBe(true)
    for (const text of ["¿apruebo?", "no apruebo", "todavia no, espera", "approve? not yet", "hola", "", "apruebo " + "x".repeat(600)]) expect(approvesInPlainWords(text)).toBe(false)
  })

  test("the meta opt-in is read from the first statement only", () => {
    expect(optsIntoUserApproval(script("return 1"))).toBe(true)
    expect(optsIntoUserApproval(script("return 1", false))).toBe(false)
    expect(optsIntoUserApproval(`export const meta = { name: "x" }\n// userApproval: true`)).toBe(false)
    expect(optsIntoUserApproval(`export const meta = { name: "x", description: "userApproval: true" }`)).toBe(false)
    expect(optsIntoUserApproval(`export const meta = { name: "x", budget: { userApproval: true } }`)).toBe(false)
    expect(optsIntoUserApproval(`export const meta = { name: "x", userApproval: false }\nconst a = { userApproval: true }`)).toBe(false)
  })

  test("what cannot be undone must be named by the user", () => {
    const push = script('await check("git push origin HEAD")')
    expect(unnamedIrreversible(push, "apruebo")).toEqual(["push"])
    expect(unnamedIrreversible(push, "apruebo; al terminar sube el PR")).toEqual([])
    expect(unnamedIrreversible(script('await check("rm -rf build")'), "apruebo; sube el PR")).toEqual(["delete"])
    expect(unnamedIrreversible(script('await check("rm -rf build")'), "apruebo, borra build")).toEqual([])
    expect(unnamedIrreversible(script('await check("git push --force")'), "approved, push it")).toEqual(["force"])
    expect(unnamedIrreversible(script('await merge(results, { strategy: "apply" })'), "apruebo")).toEqual(["merge"])
    expect(unnamedIrreversible(script('await agent("read the code")'), "apruebo")).toEqual([])
  })

  test("a start needs the opt-in, the user's approving message and nothing unnamed", () => {
    const body = script('await check("git push origin HEAD")')
    expect(userApprovalFor({ source: body, latest: message("apruebo; al terminar sube el PR") })?.id).toBe("msg_1")
    expect(userApprovalFor({ source: body, latest: message("apruebo") })).toBeUndefined()
    expect(userApprovalFor({ source: script('await check("git push origin HEAD")', false), latest: message("apruebo; sube el PR") })).toBeUndefined()
    expect(userApprovalFor({ source: body, latest: undefined })).toBeUndefined()
    expect(userApprovalFor({ source: undefined, latest: message("apruebo") })).toBeUndefined()
  })

  test("the workflow_script card is skipped only with a person's message; without a source of messages it is always asked", () => {
    const body = script('await agent("review")')
    const ask = (context = { sessionId: "ses_a", mode: "ask" }) => workflowScriptTool.approvalFor!({ script: body } as never, context)
    expect(ask()).toBe(true)
    setUserApprovalSource({ latest: () => message("apruebo"), saved: () => undefined })
    expect(ask()).toBe(false)
    expect(workflowScriptTool.preApproved!({ script: body } as never, { sessionId: "ses_a" })).toBe(true)
    setUserApprovalSource({ latest: () => message("quiza mas tarde"), saved: () => undefined })
    expect(ask()).toBe(true)
    expect(workflowScriptTool.preApproved!({ script: body } as never, { sessionId: "ses_a" })).toBe(false)
    setUserApprovalSource({ latest: () => undefined, saved: () => undefined })
    expect(ask()).toBe(true)
    // A script that did not opt in still asks, whatever the user said.
    setUserApprovalSource({ latest: () => message("apruebo"), saved: () => undefined })
    expect(workflowScriptTool.approvalFor!({ script: script('await agent("review")', false) } as never, { sessionId: "ses_a", mode: "ask" })).toBe(true)
    expect(plainWordsApproval({ help: true, script: body }, "ses_a")).toBeUndefined()
  })

  test("a saved script is found the way the layers replace each other", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mend-approval-"))
    try {
      for (const [layer, text] of [["user", script("return 1")], ["project", script("return 2")]] as const) {
        mkdirSync(path.join(dir, layer, "workflows"), { recursive: true })
        writeFileSync(path.join(dir, layer, "workflows", "ship.js"), text)
      }
      const layers = [{ dir: path.join(dir, "user") }, { dir: path.join(dir, "project") }]
      expect(savedScriptSource(layers, "ship")).toContain("return 2")
      expect(savedScriptSource(layers, "nope")).toBeUndefined()
      expect(savedScriptSource(layers, "../ship")).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("the line shown to the user quotes the real text", () => {
    expect(workflowApprovalLine("apruebo;\n al terminar sube el PR")).toBe("Aprobado por tu mensaje: «apruebo; al terminar sube el PR»")
    expect(workflowApprovalLine("x".repeat(400)).length).toBeLessThan(180)
  })
})

describe("api.session.userMessages", () => {
  const record = (layer: "user" | "project", scopeDir?: string) => ({ layer, scopeDir } as unknown as ExtensionRecord)
  const port = (calls: unknown[]) => ({
    directory: (id: string) => (id === "mine" ? "/repo" : id === "other" ? "/elsewhere" : undefined),
    userMessages: (id: string, query: unknown) => { calls.push([id, query]); return [{ id: "m1", text: "apruebo", at: 3 }] },
  })
  const api = (rec: ExtensionRecord, calls: unknown[]) => createSessionApi({ record: rec, port: port(calls) as never, fail: () => {}, now: () => 0 })

  test("returns the host's record and passes only valid since and limit", () => {
    const calls: unknown[] = []
    const session = api(record("user"), calls).session
    expect(session.userMessages("mine", { since: "m0", limit: 5 })).toEqual([{ id: "m1", text: "apruebo", at: 3 }])
    session.userMessages("mine", { since: {} as never, limit: "x" as never })
    expect(calls).toEqual([["mine", { since: "m0", limit: 5 }], ["mine", {}]])
  })

  test("an unknown session, or another project's for a project extension, answers nothing", () => {
    const calls: unknown[] = []
    expect(api(record("user"), calls).session.userMessages("ghost")).toEqual([])
    expect(api(record("project", "/repo"), calls).session.userMessages("other")).toEqual([])
    expect(calls).toEqual([])
  })
})
