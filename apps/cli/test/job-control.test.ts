import { expect, test } from "bun:test"
import { shellCanResume } from "../src/job-control"

const table = (rows: Record<string, { pgid: string; stat: string }>) => (field: string, pid: string) => rows[pid]?.[field as "pgid" | "stat"] ?? ""

test("a job of a shell can be suspended, also through a script that started it", () => {
  expect(shellCanResume(table({ 20: { pgid: "20", stat: "S+" } }), 20)).toBe(true)
  expect(shellCanResume(table({ 21: { pgid: "20", stat: "S+" }, 20: { pgid: "20", stat: "S+" } }), 21)).toBe(true)
})

test("a window that runs MendCode without a shell cannot bring it back", () => {
  expect(shellCanResume(table({ 30: { pgid: "30", stat: "Ss+" } }), 30)).toBe(false)
  expect(shellCanResume(table({ 41: { pgid: "40", stat: "S+" }, 40: { pgid: "40", stat: "Ss+" } }), 41)).toBe(false)
  expect(shellCanResume(() => "", 50)).toBe(false)
  // The leader of the group is gone, or ps cannot read it.
  expect(shellCanResume(table({ 61: { pgid: "60", stat: "S+" } }), 61)).toBe(false)
})
