import { describe, expect, test } from "bun:test"
import { commandView } from "../src/view/command-views"
import { renderToolCard } from "../src/view/tool-card"

const read = (command: string, text: string, failed = false) => {
  const view = commandView({ command, text, failed })
  return view && { facts: view.facts.map((span) => span.text).join(""), rows: view.rows.map((row) => row.map((span) => span.text).join("")) }
}
const card = (command: string, text: string, extra: Partial<Parameters<typeof renderToolCard>[0]> = {}) =>
  renderToolCard({ title: `shell: ${command}`, text, status: "ok", width: 80, expanded: true, level: "preview", frame: 0, tailLines: 5, commandViews: true, ...extra }).map((row) => row.map((span) => span.text).join("").trimEnd())

describe("GitHub's gh", () => {
  test("a list of pull requests is their number, title, state and branch", () => {
    expect(read("gh pr list -R acme/app -L 2", "12\tFix the login\tfix/login\tOPEN\t2026-12-19T06:01:12Z\n11\tNew menu\tmenu\tDRAFT\t2026-12-18T06:01:07Z")).toEqual({
      facts: "1 open · 1 draft",
      rows: ["#12 Fix the login  open  fix/login  2026-12-19", "#11 New menu  draft  menu  2026-12-18"],
    })
  })

  test("checks put what failed first, also when gh itself ends with an error", () => {
    expect(read("gh pr checks 12", "lint\tpass\t12s\thttps://x/1\t\nunit\tfail\t3m43s\thttps://x/2\t\nreview\tpending\t0\thttps://x/3\tWaiting", true)).toEqual({
      facts: "1 pass · 1 fail · 1 pending",
      rows: ["fail  unit  3m43s", "pending  review  Waiting", "pass  lint  12s"],
    })
  })

  test("runs, issues and releases read by their own columns", () => {
    expect(read("gh run list -L 1", "completed\tfailure\tNightly\tnightly\tmain\tschedule\t504\t14s\t2026-12-19T12:01:28Z")?.rows).toEqual(["failure  Nightly  nightly · main · 14s  504"])
    expect(read("gh issue list", "7\tOPEN\tMenu is cut\tbug\t2026-12-19T12:01:28Z")?.rows).toEqual(["#7 Menu is cut  open  bug  2026-12-19"])
    expect(read("gh release list", "App 2\tLatest\tv2\t2026-12-19T12:01:28Z\nApp 1\t\tv1\t2026-12-01T12:01:28Z")).toEqual({ facts: "2 releases", rows: ["v2  App 2  latest  2026-12-19", "v1  App 1  2026-12-01"] })
  })

  test("a pull request's page is its title, who wrote it and its description", () => {
    expect(read("gh pr view 12", "title:\tFix the login\nstate:\tOPEN\nauthor:\tana (Ana)\nlabels:\t\nnumber:\t12\nadditions:\t20\ndeletions:\t3\n--\nThe session expired.\n")).toEqual({
      facts: "#12 · open · +20 -3",
      rows: ["Fix the login", "ana", "The session expired."],
    })
  })

  test("creating one says its number", () => {
    expect(read("gh pr create --title x --body y", "https://github.com/acme/app/pull/13")).toEqual({ facts: "#13", rows: ["https://github.com/acme/app/pull/13"] })
  })

  test("JSON, logs, pipes and other programs are left as printed", () => {
    const row = "12\tFix the login\tfix/login\tOPEN\t2026-12-19T06:01:12Z"
    for (const command of ["gh pr list --json number", "gh pr list | grep login", "gh pr list && ls", "gh run view 5 --log", "gh api repos/acme/app", "gh pr list; gh issue list"]) expect(read(command, row)).toBeUndefined()
    expect(read("gh pr list", "no pull requests match your search")).toBeUndefined()
  })
})

describe("what did not pass", () => {
  const bun = [
    "a.test.ts:", "1 | test(\"adds\")", "error: expect(received).toBe(expected)", "", "Expected: 3", "Received: 2", "", "      at <anonymous> (/work/app/a.test.ts:2:30)", "(fail) adds [1.96ms]",
    "(pass) fine [0.1ms]", "TypeError: no name", "      at <anonymous> (/work/app/a.test.ts:4:49)", "(fail) throws [0.05ms]", "", " 1 pass", " 2 fail", "Ran 3 tests across 1 file. [12.00ms]",
  ].join("\n")

  test("each failing test with its values or its error, and where", () => {
    expect(read("bun test", bun, true)?.rows).toEqual(["✗ adds", "  expected 3, received 2", "  /work/app/a.test.ts:2", "✗ throws", "  TypeError: no name", "  /work/app/a.test.ts:4"])
  })

  test("other runners name their failures in their own way", () => {
    expect(read("npx vitest run", " FAIL  src/a.test.ts > menu > opens\nAssertionError: expected 1 to be 2\n ❯ src/a.test.ts:5:13\n\n Tests  1 failed (1)", true)?.rows).toEqual(["✗ src/a.test.ts > menu > opens", "  AssertionError: expected 1 to be 2", "  src/a.test.ts:5"])
    expect(read("pytest -q", "FAILED tests/test_a.py::test_x - AssertionError: no\n1 failed in 0.1s", true)?.rows).toEqual(["✗ tests/test_a.py::test_x"])
    expect(read("cargo test", "test parse::empty ... FAILED\ntest parse::ok ... ok", true)?.rows).toEqual(["✗ parse::empty"])
    expect(read("go test ./...", "--- FAIL: TestMenu (0.00s)\nFAIL", true)?.rows).toEqual(["✗ TestMenu"])
  })

  test("the errors of a type check list under their file", () => {
    expect(read("bunx tsc --noEmit", "src/a.ts(5,3): error TS2322: Type 'a' is not 'b'.\nsrc/a.ts(9,1): error TS2304: Cannot find name 'x'.\nsrc/b.ts:1:2 - error TS1005: ';' expected.", true)?.rows).toEqual([
      "src/a.ts", "  5:3  Type 'a' is not 'b'.  TS2322", "  9:1  Cannot find name 'x'.  TS2304", "src/b.ts", "  1:2  ';' expected.  TS1005",
    ])
  })

  test("a run where everything passed keeps its one-line summary, and a failure nobody can read keeps its output", () => {
    expect(read("bun test", "(pass) fine [0.1ms]\n\n 1 pass\n 0 fail")).toBeUndefined()
    expect(card("bun test", "error: Cannot find module './x'", { status: "error", exitCode: 1 }).join("\n")).toContain("Cannot find module './x'")
  })

  test("a failed run that ends in a pipe still lists what failed", () => {
    const rows = card("bun test 2>&1 | tail -40", bun)
    expect(rows[0]).toContain("1 pass · 2 fail")
    expect(rows.join("\n")).toContain("✗ adds")
  })
})

describe("installing packages", () => {
  test("what came, what went and what the manager warns about", () => {
    expect(read("npm install is-odd", "npm warn deprecated old@1.0.0: use new\n\nadded 2 packages, removed 1 package, and audited 3 packages in 854ms\n\n3 high severity vulnerabilities")).toEqual({ facts: "+2 -1 packages · 3 vulnerabilities", rows: ["deprecated old@1.0.0: use new"] })
    expect(read("bun add is-even", "bun add v1.3.13 (bf2e2cec)\nResolving dependencies\nSaved lockfile\n\ninstalled is-even@1.0.0\n\n5 packages installed [855.00ms]")).toEqual({ facts: "+5 packages", rows: ["+ is-even 1.0.0"] })
    expect(read("cd app && pnpm add zod", "Packages: +1\n+\n\ndependencies:\n+ zod 4.1.0\n\nDone in 1.2s")).toEqual({ facts: "+1 package", rows: ["+ zod 4.1.0"] })
    expect(read("pip install idna", "Collecting idna\nSuccessfully installed idna-3.7")).toEqual({ facts: "+1 package", rows: ["+ idna 3.7"] })
    expect(read("bun install --frozen-lockfile", "Checked 76 packages (no changes) [22.00ms]")).toEqual({ facts: "no changes", rows: [] })
  })

  test("a failed install keeps its output", () => {
    expect(read("npm install x", "npm error 404 Not Found", true)).toBeUndefined()
  })
})

test("the card keeps inside its width, says how much it left out, and an opened card shows the output as it came", () => {
  const list = Array.from({ length: 30 }, (_, at) => `${at + 1}\t${"word ".repeat(30)}\tbranch\tOPEN\t2026-12-19T06:01:12Z`).join("\n")
  const rows = card("gh pr list", list)
  expect(rows).toHaveLength(12)
  expect(rows.at(-1)).toContain("+20 lines")
  expect(rows.every((row) => row.length <= 80 && !row.includes("\t"))).toBe(true)
  expect(card("gh pr list", list, { level: "full" }).join("\n")).not.toContain("#1 ")
  expect(card("gh pr list", list, { commandViews: false }).join("\n")).not.toContain("#1 ")
})
