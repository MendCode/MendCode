import { describe, expect, test } from "bun:test"
import { gitCommands, gitView } from "../src/view/git-output"
import { renderToolCard } from "../src/view/tool-card"

const read = (command: string, output: string) => {
  const view = gitView(command, output.split("\n"))
  return view && { facts: view.facts.map((span) => span.text).join(""), rows: view.rows.map((row) => row.map((span) => span.text).join("")) }
}
const card = (command: string, text: string, extra: Partial<Parameters<typeof renderToolCard>[0]> = {}) =>
  renderToolCard({ title: `shell: ${command}`, text, status: "ok", width: 80, expanded: true, level: "preview", frame: 0, tailLines: 5, ...extra }).map((row) => row.map((span) => span.text).join("").trimEnd())

describe("git output in the full view", () => {
  test("only a line that runs git alone is read", () => {
    expect(gitCommands("git status")).toEqual(["status"])
    expect(gitCommands('cd app && git add . && git commit -m "a && b"')).toEqual(["add", "commit"])
    expect(gitCommands("git -C ../x --no-pager log --oneline -5 | head -3")).toEqual(["log"])
    expect(gitCommands("git status && bun test")).toBeUndefined()
    expect(gitCommands("git log | grep fix")).toBeUndefined()
    expect(gitCommands("git config --list")).toBeUndefined()
    expect(gitCommands("echo legit status")).toBeUndefined()
  })

  test("a status is its branch and its files by state, long or short", () => {
    const long = read("git status", "On branch main\nYour branch is up to date with 'origin/main'.\n\nChanges to be committed:\n  (use \"git restore --staged <file>...\" to unstage)\n\tnew file:   src/a.ts\n\nChanges not staged for commit:\n  (use \"git add <file>...\" to update what will be committed)\n\tmodified:   src/b.ts\n\nUntracked files:\n  (use \"git add <file>...\" to include in what will be committed)\n\tnotes.md\n")
    expect(long).toEqual({ facts: "main · 1 new · 1 modified · 1 untracked", rows: ["Your branch is up to date with 'origin/main'.", "staged", "A src/a.ts", "not staged", "M src/b.ts", "untracked", "? notes.md"] })
    expect(read("git status -sb", "## main...origin/main [ahead 2]\n M src/b.ts\nA  src/a.ts\n?? notes.md")).toEqual({ facts: "main · 1 modified · 1 new · 1 untracked", rows: ["ahead 2", "M src/b.ts", "A src/a.ts  staged", "? notes.md"] })
    expect(read("git status", "On branch main\nnothing to commit, working tree clean")).toEqual({ facts: "main", rows: ["working tree clean"] })
  })

  test("a log is one row per commit, with its author and date when git gave them", () => {
    expect(read("git log --oneline -2", "a1b2c3d (HEAD -> main) Fix the login\ne4f5a6b Add tests")).toEqual({ facts: "2 commits", rows: ["a1b2c3d Fix the login  HEAD -> main", "e4f5a6b Add tests"] })
    expect(read("git log -1", "commit a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0\nAuthor: Ana <ana@example.com>\nDate:   Fri Dec 18 22:21:11 2026 -0500\n\n    Fix the login\n\n    The session expired.")?.rows).toEqual(["a1b2c3d4e Fix the login  Ana · Fri Dec 18 22:21 2026", "    The session expired."])
  })

  test("a branch list keeps each branch's name", () => {
    expect(read("git branch -v", "* main  a1b2c3d Fix the login\n  next  e4f5a6b Add tests")?.rows).toEqual(["main  a1b2c3d Fix the login", "next  e4f5a6b Add tests"])
  })

  test("a diff, a stat, a commit and a push each say what changed", () => {
    expect(read("git diff", "diff --git a/x.ts b/x.ts\nindex 1a2b3c4..5d6e7f8 100644\n--- a/x.ts\n+++ b/x.ts\n@@ -1,2 +1,2 @@ function a\n same\n-old\n+new")).toEqual({ facts: "+1 -1", rows: ["x.ts", "line 1  function a", " same", "-old", "+new"] })
    expect(read("git diff --stat", " src/a.ts | 12 +++--\n 1 file changed, 8 insertions(+), 4 deletions(-)")).toEqual({ facts: "1 file +8 -4", rows: ["src/a.ts  12 +++--"] })
    expect(read('git commit -m "x"', "[main a1b2c3d] Fix the login\n 2 files changed, 3 insertions(+)")).toEqual({ facts: "main · 2 files +3", rows: ["a1b2c3d Fix the login"] })
    expect(read("git push", "Enumerating objects: 5, done.\nWriting objects: 100% (3/3), done.\nTo https://github.com/acme/app.git\n   a1b2c3d..e4f5a6b  main -> main")).toEqual({ facts: "", rows: ["github.com/acme/app", "main → main"] })
  })

  test("a line it does not know stays as printed, and output with nothing of git's is left to the plain card", () => {
    expect(read("git status", "On branch main\nsomething else entirely")?.rows).toEqual(["something else entirely"])
    expect(read("git log --format=%an", "Ana\nBeto")).toBeUndefined()
  })

  test("an address never shows the credentials written in it", () => {
    expect(read("git push", "To https://user:secret@github.com/acme/app.git\n   a1b2c3d..e4f5a6b  main -> main")?.rows[0]).toBe("github.com/acme/app")
  })

  test("only the full view draws it; an opened card and a failure show the output as it came", () => {
    const output = "## main\n M src/b.ts"
    expect(card("git status -sb", output, { commandViews: true }).join("\n")).toContain("M src/b.ts")
    expect(card("git status -sb", output, { commandViews: true })[0]).toContain("main · 1 modified")
    expect(card("git status -sb", output).join("\n")).toContain("## main")
    expect(card("git status -sb", output, { commandViews: true, level: "full" }).join("\n")).toContain("## main")
    expect(card("git status -sb", output, { commandViews: true, density: "line" })).toHaveLength(1)
    expect(card("git status -sb", "fatal: not a git repository", { commandViews: true, status: "error", exitCode: 128 }).join("\n")).toContain("fatal: not a git repository")
  })

  test("a long log is cut with how many more there are, inside the width", () => {
    const rows = card("git log --oneline", Array.from({ length: 30 }, (_, at) => `a1b2c${String(at).padStart(2, "0")} ${"word ".repeat(30)}`).join("\n"), { commandViews: true })
    expect(rows).toHaveLength(12)
    expect(rows.at(-1)).toContain("+20 lines")
    expect(rows.every((row) => row.length <= 80)).toBe(true)
  })
})
