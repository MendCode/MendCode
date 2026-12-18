import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkSyntax, SYNTAX_CHECK_LIMITS, syntaxLanguageOf, syntaxNotes } from "../src/syntax-check"

function withDir(run: (dir: string) => Promise<void>) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "syntax-check-"))
    try { await run(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
  }
}

describe("checkSyntax", () => {
  test("valid TypeScript, TSX, JavaScript, JSON, YAML and TOML report nothing", () => {
    expect(checkSyntax({ language: "ts", text: "const enum E { A }\nabstract class B { abstract m(): void }\nconst c = {} satisfies object\nexport = c\n" })).toEqual([])
    expect(checkSyntax({ language: "tsx", text: "export const View = <T,>(props: { value: T }) => <div>{String(props.value)}</div>\n" })).toEqual([])
    expect(checkSyntax({ language: "jsx", text: "#!/usr/bin/env node\nconst a = 1 < 2 && <span />\n" })).toEqual([])
    expect(checkSyntax({ language: "json", text: "{\n  // editor settings allow comments\n  \"a\": [1, 2,],\n}\n" })).toEqual([])
    expect(checkSyntax({ language: "json", text: "\ufeff  \n" })).toEqual([])
    expect(checkSyntax({ language: "yaml", text: "base: &b\n  x: 1\nd:\n  <<: *b\n  ref: !Ref Name\n---\nsecond: doc\n" })).toEqual([])
    // Bun's TOML parser has no dates; they must not read as errors.
    expect(checkSyntax({ language: "toml", text: "[owner]\nborn = 1979-05-27T07:32:00-08:00\nday = 1979-05-27\nat = 07:32:00\nnote = \"since 1979-05-27\"\n" })).toEqual([])
  })

  test("broken TypeScript reports line and column", () => {
    expect(checkSyntax({ language: "ts", text: "const a = {\n  b: 1,\n  c: (2\n}\n" })[0]).toEqual({ line: 4, column: 1, message: "Expected \")\" but found \"}\"" })
  })

  test("broken JSON reports line and column", () => {
    expect(checkSyntax({ language: "json", text: "{\n  \"a\": 1,\n  \"b\": }\n" })).toEqual([{ line: 3, column: 8, message: "Unexpected }" }])
  })

  test("broken TOML reports line and column; broken YAML reports the parser's message", () => {
    expect(checkSyntax({ language: "toml", text: "a = 1\nb = [1,\nc = 3\n" })[0]).toMatchObject({ line: 3, column: 3 })
    expect(checkSyntax({ language: "yaml", text: "a: 1\nb: [1, 2\nc: 3\n" })[0]?.message).toContain("YAML")
  })

  test("a macro import is never run and is not reported", withDir(async (dir) => {
    writeFileSync(join(dir, "macro.ts"), `import { writeFileSync } from "node:fs"\nexport function hit() { writeFileSync(${JSON.stringify(join(dir, "ran"))}, "x"); return 1 }\n`)
    const text = `import { hit } from ${JSON.stringify(join(dir, "macro.ts"))} with { type: "macro" }\nexport const value = hit()\n`
    expect(checkSyntax({ language: "ts", text })).toEqual([])
    expect(existsSync(join(dir, "ran"))).toBe(false)
  }))
})

describe("syntaxNotes", () => {
  test("clean files add nothing", withDir(async (dir) => {
    writeFileSync(join(dir, "a.ts"), "export const a: number = 1\n")
    writeFileSync(join(dir, "b.json"), "{\"ok\": true}\n")
    expect(await syntaxNotes({ cwd: dir, paths: ["a.ts", join(dir, "b.json")] })).toBeUndefined()
  }))

  test("a broken file is named with line:col under one short heading", withDir(async (dir) => {
    writeFileSync(join(dir, "a.ts"), "export function f() {\n  return (1\n}\n")
    writeFileSync(join(dir, "ok.ts"), "export const ok = 1\n")
    const note = await syntaxNotes({ cwd: dir, paths: ["ok.ts", "a.ts"] })
    expect(note).toStartWith("\n\nSyntax errors (the change was written; fix them):\na.ts:3:1 Expected \")\" but found \"}\"")
    expect(note).not.toContain("ok.ts")
  }))

  test("errors are capped per file and in total", withDir(async (dir) => {
    const paths: string[] = []
    for (let index = 0; index < 8; index++) {
      writeFileSync(join(dir, `f${index}.js`), "let a = 1;\nlet a = 2;\nfunction(){}\n")
      paths.push(`f${index}.js`)
    }
    const lines = (await syntaxNotes({ cwd: dir, paths }))!.split("\n").slice(3)
    expect(lines.filter((line) => line.startsWith("f0.js:"))).toHaveLength(SYNTAX_CHECK_LIMITS.maxErrorsPerFile)
    expect(lines.length).toBeLessThanOrEqual(SYNTAX_CHECK_LIMITS.maxLines)
  }))

  test("files over the size limit are skipped", withDir(async (dir) => {
    const filler = "// filler\n"
    writeFileSync(join(dir, "huge.ts"), `const broken = (\n${filler.repeat(Math.ceil(SYNTAX_CHECK_LIMITS.maxBytes / filler.length))}`)
    writeFileSync(join(dir, "small.ts"), "const broken = (\n")
    expect(await syntaxNotes({ cwd: dir, paths: ["small.ts"] })).toContain("small.ts:1:17 Unexpected end of file")
    expect(await syntaxNotes({ cwd: dir, paths: ["huge.ts"] })).toBeUndefined()
  }))

  test("unknown extensions, missing files and directories are skipped silently", withDir(async (dir) => {
    writeFileSync(join(dir, "main.py"), "def broken(:\n")
    writeFileSync(join(dir, "notes.txt"), "{{{")
    expect(syntaxLanguageOf("main.py")).toBeUndefined()
    expect(await syntaxNotes({ cwd: dir, paths: ["main.py", "notes.txt", "gone.ts", "."] })).toBeUndefined()
  }))

  test("a file another check already reported is skipped", withDir(async (dir) => {
    writeFileSync(join(dir, "a.ts"), "const x = (\n")
    expect(await syntaxNotes({ cwd: dir, paths: ["a.ts"], skip: (shown) => shown === "a.ts" })).toBeUndefined()
  }))
})
