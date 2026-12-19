import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { derivedReads, shellCommands, shellPaths } from "../src/extensions/shell-paths"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function project(files: string[]) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "shell-paths-")))
  dirs.push(dir)
  for (const file of files) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    writeFileSync(path.join(dir, file), "x")
  }
  return dir
}

describe("the paths a tool call reaches, asked of read rules", () => {
  test("words split like sh, operators start a new command, a cd prefixes later relative words, the program is not a path", () => {
    expect(shellCommands(`cat "a b/c" | grep -n x > out.txt; echo 'hi there'`)).toEqual([["cat", "a b/c"], ["grep", "-n", "x", "out.txt"], ["echo", "hi there"]])
    const cwd = project(["notes.txt"])
    expect(shellPaths("cd private && cat keys.txt notes.txt", cwd)).toEqual(["private", "private/keys.txt", "private/notes.txt"])
    expect(shellPaths("cat notes.txt missing.txt --out=dir/x FOO=bar/baz -n https://h.test/a/b", cwd)).toEqual(["notes.txt", "dir/x", "bar/baz"])
  })

  test("a folder a call names is asked both as named and as folder/", () => {
    const cwd = project(["private/keys.txt"])
    expect(derivedReads("grep", { pattern: "x", path: "private" }, cwd)).toEqual(["private", "private/"])
    expect(derivedReads("shell", { command: "cd private && cat keys.txt" }, cwd)).toEqual(["private", "private/", "private/keys.txt"])
    expect(derivedReads("ls", { path: "private/" }, cwd)).toEqual(["private/"])
  })

  test("`cd -` returns to the folder before, and its redirection target is never taken for the new folder", () => {
    const cwd = project(["notes.txt", "other/a.txt"])
    expect(shellPaths("cd other; cat a.txt; cd - >/dev/null; curl -fsSL --max-time 12 https://h.test/x; cat notes.txt", cwd)).toEqual(["other", "other/a.txt", "notes.txt"])
  })

  test("a path under a file (ENOTDIR), or one too long to look up, is no folder and never throws", () => {
    const cwd = project(["notes.txt"])
    // A `cd` into a file, then a plain word: the lookup of `notes.txt/12` fails with ENOTDIR, which `throwIfNoEntry` does not cover.
    expect(() => derivedReads("shell", { command: "cd notes.txt; curl --max-time 12 https://h.test/x" }, cwd)).not.toThrow()
    expect(derivedReads("shell", { command: "cd /dev/null; curl --max-time 12 https://h.test/x" }, cwd)).toEqual(["/dev/null", "/dev/null/12"])
    expect(() => derivedReads("grep", { pattern: "x", path: `${"a".repeat(300)}/${"b".repeat(300)}` }, cwd)).not.toThrow()
  })

  test("words no file can have (an awk program, a part over 255 bytes, a line break) are not paths, and the two commands that failed turns now pass", () => {
    const cwd = project(["notes.txt"])
    const program = `/SPDX|${Array.from({ length: 14 }, (_, i) => `SOME_LONG_FUNCTION_NAME_${i}`).join("|")}|LICENSE GRANT|RESTRICTIONS/ {print NR ":" $0}`
    const awk = `for f in a b; do curl -fsSL "https://h.test/$f" | awk '${program}'; done`
    expect(derivedReads("shell", { command: awk }, cwd)).toEqual([])
    expect(derivedReads("shell", { command: "cd - >/dev/null; curl -fsSL --max-time 12 https://h.test/x | jq -c '.a'" }, cwd)).toEqual([])
    expect(derivedReads("shell", { command: "cat 'a\nb' notes.txt" }, cwd)).toEqual(["notes.txt"])
    expect(derivedReads("read", { paths: [{ path: `${"x".repeat(256)}/y` }, { path: "notes.txt" }] }, cwd)).toEqual(["notes.txt"])
  })

  test.skipIf(process.platform === "win32")("a file whose name holds a line break is still asked about, in a command and in a tool's arguments", () => {
    const cwd = project(["private/a\nb", "private/c\rd"])
    expect(derivedReads("shell", { command: "cat 'private/a\nb'" }, cwd)).toEqual(["private/a\nb"])
    expect(derivedReads("shell", { command: "cd private && cat 'a\nb'" }, cwd)).toContain("private/a\nb")
    expect(derivedReads("read", { paths: [{ path: "private/a\nb" }] }, cwd)).toEqual(["private/a\nb"])
    expect(derivedReads("grep", { pattern: "x", path: "private/c\rd" }, cwd)).toEqual(["private/c\rd"])
  })
})
