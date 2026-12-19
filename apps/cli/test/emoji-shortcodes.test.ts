import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { completedShortcode, emojiMentions, endsInShortcode, findEmojiToken, loadEmojiTable, parseEmojiTable } from "../src/view/emoji-shortcodes"
import { DEFAULT_TUI_PROFILE, writeTuiProfile } from "../src/view/tui-profile"
import { appHarness, cleanTemps, tempDir } from "./session-ui-harness"

afterAll(cleanTemps)

const table = parseEmojiTable("🔥 fire\n👍 +1 thumbsup\n🎉 tada\n🚒 fire_engine\n😄 smile")
const complete = (text: string) => completedShortcode(table, text.split("\n"), text.split("\n").length - 1, [...text.split("\n").at(-1)!].length)

describe("emoji shortcode data", () => {
  test("the generated table holds the Discord names and loads from its own module", async () => {
    const real = await loadEmojiTable()
    expect(real.glyphs.get("fire")).toBe("🔥")
    expect(real.glyphs.get("thumbsup")).toBe("👍")
    expect(real.glyphs.get("+1")).toBe("👍")
    expect(real.names.length).toBeGreaterThan(1500)
  })
})

describe("converting a completed :name:", () => {
  test("a known name becomes its emoji, an alias too", () => {
    expect(complete(":fire:")).toEqual({ start: 0, glyph: "🔥" })
    expect(complete("great :thumbsup:")).toEqual({ start: 6, glyph: "👍" })
    expect(complete("ok (:+1:")).toEqual({ start: 4, glyph: "👍" })
    expect(complete(":FIRE:")).toEqual({ start: 0, glyph: "🔥" })
  })

  test("an unknown name stays as typed", () => {
    expect(complete(":nonsense:")).toBeUndefined()
  })

  test("code spans and fenced code blocks are never touched", () => {
    expect(complete("run `echo :fire:")).toBeUndefined()
    expect(complete("```\n:fire:")).toBeUndefined()
    expect(complete("```ts\nconst a = 1\n```\n:fire:")).toEqual({ start: 0, glyph: "🔥" })
    expect(complete("`code` and :fire:")).toEqual({ start: 11, glyph: "🔥" })
  })

  test("a span of several backticks and a fence with another marker inside it are still code", () => {
    expect(complete("run ``a ` b :fire:")).toBeUndefined()
    expect(complete("``a ` b`` :fire:")).toMatchObject({ glyph: "🔥" })
    expect(complete("```\n~~~\n:fire:")).toBeUndefined()
    expect(complete("````\n```\n:fire:")).toBeUndefined()
    expect(complete("````\n```\n````\n:fire:")).toMatchObject({ glyph: "🔥" })
  })

  test("URLs, paths and times with colons are not shortcodes", () => {
    for (const text of ["http://fire:", "see https://host:fire:", "C:\\fire:", "12:fire:", "a::fire:", "std::fire:", "word:fire:"]) expect(complete(text)).toBeUndefined()
    expect(endsInShortcode("http://example.com:8080:")).toBe(false)
    expect(endsInShortcode("hello :fire:")).toBe(true)
    expect(endsInShortcode("hello :fire")).toBe(false)
  })
})

describe("the suggestion popup", () => {
  test("the token needs a colon at a word start and two or more characters", () => {
    expect(findEmojiToken([":f"], 0, 2)).toBeUndefined()
    expect(findEmojiToken([":fi"], 0, 3)).toEqual({ start: 0, query: "fi", emoji: true })
    expect(findEmojiToken(["so :thu"], 0, 7)).toEqual({ start: 3, query: "thu", emoji: true })
    expect(findEmojiToken(["http://fi"], 0, 9)).toBeUndefined()
    expect(findEmojiToken(["`x :fi"], 0, 6)).toBeUndefined()
    expect(findEmojiToken(["```", ":fi"], 1, 3)).toBeUndefined()
  })

  test("names starting with the query come first, then names containing it", () => {
    expect(emojiMentions(table, "fi").map((entry) => entry.path)).toEqual(["fire", "fire_engine"])
    expect(emojiMentions(table, "re").map((entry) => entry.path)).toEqual(["fire", "fire_engine"])
    expect(emojiMentions(table, "ta")[0]).toEqual({ path: "tada", kind: "emoji", glyph: "🎉" })
    expect(emojiMentions(table, "zzz")).toEqual([])
  })
})

function chat(emojiShortcodes?: boolean, settings?: Record<string, unknown>, dataDir = tempDir()) {
  if (emojiShortcodes !== undefined) writeTuiProfile(dataDir, { ...DEFAULT_TUI_PROFILE, emojiShortcodes })
  const h = appHarness({ width: 100, height: 30, mode: "balanced", dataDir })
  if (settings) h.app.applySettings(settings)
  return h
}

describe("tier defaults", () => {
  test("minimalist has no shortcodes: :fire: stays as typed and nothing is listed", async () => {
    const h = chat(undefined, { tier: "minimalist" })
    await flush()
    await type(h, "hot :fire: :thumbs")
    await flush()
    h.app.render()
    expect(h.app.editor.text).toBe("hot :fire: :thumbs")
    expect(h.text().some((row) => row.includes(":thumbsup:"))).toBe(false)
  })

  test("balanced and full convert :fire:, and /tier emoji_shortcodes on brings it to minimalist", async () => {
    for (const settings of [{ tier: "balanced" }, { tier: "full" }, { tier: "minimalist", features: { emoji_shortcodes: true } }]) {
      const h = chat(undefined, settings)
      await flush()
      await type(h, "hot :fire:")
      expect(h.app.editor.text).toBe("hot 🔥")
    }
  })

  test("the emojiShortcodes setting still turns them off in a tier that has them", async () => {
    const h = chat(false, { tier: "full" })
    await flush()
    await type(h, "hot :fire:")
    expect(h.app.editor.text).toBe("hot :fire:")
  })

  test("your own emoji are listed only in the full tier", async () => {
    const listed = async (tier: string) => {
      const dataDir = tempDir()
      mkdirSync(join(dataDir, "emojis"), { recursive: true })
      writeFileSync(join(dataDir, "emojis", "partyblob.png"), "")
      const h = chat(undefined, { tier }, dataDir)
      await flush()
      await type(h, "hi :partyb")
      await flush()
      h.app.render()
      return h.text().some((row) => row.includes(":partyblob:"))
    }
    expect(await listed("balanced")).toBe(false)
    expect(await listed("full")).toBe(true)
  })
})
const type = async (h: ReturnType<typeof chat>, text: string) => { for (const ch of text) await h.app.onKey(ch) }
const flush = () => new Promise((resolve) => setTimeout(resolve, 20))

describe("the composer", () => {
  test("typing the closing colon converts :fire: in place", async () => {
    const h = chat()
    await type(h, "hot :fire:")
    expect(h.app.editor.text).toBe("hot 🔥")
  })

  test("a typed :fi lists matching names and Tab picks one", async () => {
    const h = chat()
    await type(h, "go :thumbs")
    await flush()
    h.app.render()
    expect(h.text().some((row) => row.includes(":thumbsup:"))).toBe(true)
    await h.app.onKey("\t")
    expect(h.app.editor.text).toBe("go 👍 ")
  })

  test("code and URLs typed in the composer stay as written", async () => {
    const h = chat()
    await type(h, "`:fire:` http://a:fire:")
    expect(h.app.editor.text).toBe("`:fire:` http://a:fire:")
  })

  test("with the setting off nothing converts and nothing is suggested", async () => {
    const h = chat(false)
    await type(h, "hot :fire:")
    await flush()
    h.app.render()
    expect(h.app.editor.text).toBe("hot :fire:")
    expect(h.text().some((row) => row.includes("🔥"))).toBe(false)
  })
})

describe("the data loads lazily", () => {
  test("the table module is not in the app's startup graph and loads on the first shortcode", () => {
    const script = `await import("./src/ui/app.ts")
const loaded = () => Object.keys(require.cache).some((k) => k.endsWith("/view/emoji-data.ts"))
const before = loaded()
const { loadEmojiTable, loadedEmojiTable } = await import("./src/view/emoji-shortcodes.ts")
const untouched = loadedEmojiTable() === undefined
await loadEmojiTable()
console.log(JSON.stringify({ before, untouched, after: loaded() }))`
    const result = Bun.spawnSync(["bun", "-e", script], { cwd: `${import.meta.dir}/..`, stdout: "pipe", stderr: "pipe" })
    expect(result.exitCode, result.stderr.toString()).toBe(0)
    expect(JSON.parse(result.stdout.toString().trim())).toEqual({ before: false, untouched: true, after: true })
  })
})
