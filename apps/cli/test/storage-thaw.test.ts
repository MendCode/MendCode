import { expect, test } from "bun:test"
import { parseAutomation } from "../src/automation"

test("thaw is local and exclusive, never a cleanup or a report", () => {
  expect(parseAutomation(["storage", "--thaw"])).toMatchObject({ ok: true, command: { kind: "storage", thaw: true, offline: true, clean: false } })
  expect(parseAutomation(["--dir", "/tmp/example", "storage", "--thaw"])).toMatchObject({ ok: true, command: { dir: "/tmp/example", thaw: true } })
  for (const flag of ["--dry-run", "--clean", "--compact", "--worktrees", "--vacuum"]) expect(parseAutomation(["storage", "--thaw", flag]).ok).toBe(false)
})
