import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { deflateSync } from "node:zlib"
import { EMOJI_USAGE, parseEmojiCommand, runEmojiCommand } from "../src/emoji-command"
import { createEmojiGate } from "../src/emoji/gate"
import { createEmojiScene, frameAt } from "../src/emoji/render"
import { decodeStored, EMOJI_SIDE, encodeEmoji, normalizeEmoji } from "../src/emoji/image"
import { checkUrl, fetchBytes, privateHost, publicAddresses } from "../../../packages/tools/src/emoji-fetch"
import { addEmoji, exportPack, importPack, listEmojis, removeEmoji, removePack } from "../src/emoji/store"
import { readZip, writeZip } from "../src/emoji/zip"
import { encodeImagePng } from "../src/ui/image-protocol"
import type { Line } from "../src/ui/theme"
import { bodyText, drawnCol, wordSpan, type SelectionMap } from "../src/ui/selection"

const temps: string[] = []
const temp = () => { const dir = mkdtempSync(path.join(tmpdir(), "mend-emoji-")); temps.push(dir); return dir }
afterAll(() => { for (const dir of temps) rmSync(dir, { recursive: true, force: true }) })

const solid = (width: number, height: number, rgba: [number, number, number, number]) => ({ width, height, rgba: Uint8Array.from({ length: width * height * 4 }, (_, i) => rgba[i % 4]!) })
const png = (width = 64, height = 32) => encodeImagePng(solid(width, height, [200, 30, 30, 255]))

/** A two-frame GIF, 4x4, a red then a blue block, delays 10 and 20 hundredths. Each pixel pair is preceded by a clear code so every code stays 3 bits wide. */
function gif(secondFrameHasControl = true): Uint8Array {
  const lzw = (codes: number[]) => {
    let bits = 0, count = 0
    const out: number[] = []
    for (const code of codes) { bits |= code << count; count += 3; while (count >= 8) { out.push(bits & 255); bits >>= 8; count -= 8 } }
    if (count) out.push(bits & 255)
    return out
  }
  const frame = (color: number, delay: number) => {
    const codes = [...Array(8).fill([4, color, color]).flat(), 5]
    const data = lzw(codes)
    return [...(delay >= 0 ? [0x21, 0xf9, 4, 0, delay, 0, 0, 0] : []), 0x2c, 0, 0, 0, 0, 4, 0, 4, 0, 0, 2, data.length, ...data, 0]
  }
  return Uint8Array.from([...Buffer.from("GIF89a"), 4, 0, 4, 0, 0x81, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 0, 0, 0, 0, ...frame(0, secondFrameHasControl ? 10 : 50), ...frame(1, secondFrameHasControl ? 20 : -1), 0x3b])
}

describe("normalizing a picture", () => {
  test("a still picture becomes a 40 square PNG on a transparent background", async () => {
    const image = await normalizeEmoji(png(64, 32))
    expect(image.frames).toHaveLength(1)
    expect(image.frames[0]!.width).toBe(EMOJI_SIDE)
    const stored = encodeEmoji(image)
    expect(stored.ext).toBe("png")
    const row = (y: number) => image.frames[0]!.rgba[(y * EMOJI_SIDE + 20) * 4 + 3]
    expect([row(0), row(20)]).toEqual([0, 255])
    expect(decodeStored(stored.bytes).frames[0]!.width).toBe(EMOJI_SIDE)
  })

  test("a GIF keeps its frames and delays, and stores as one animated file", async () => {
    const image = await normalizeEmoji(gif())
    expect(image.frames).toHaveLength(2)
    expect(image.delays).toEqual([100, 200])
    const stored = encodeEmoji(image)
    expect(stored.ext).toBe("anim")
    expect(decodeStored(stored.bytes).frames).toHaveLength(2)
  })

  test("a GIF frame without a control block takes the default delay, not the previous frame's", async () => {
    const image = await normalizeEmoji(gif(false))
    expect(image.delays).toEqual([500, 100])
  })

  test("a GIF frame far larger than its canvas is refused before it is laid out", async () => {
    const bytes = gif()
    const frame = bytes.indexOf(0x2c)
    bytes.set([255, 255, 255, 255], frame + 5)
    await expect(normalizeEmoji(bytes)).rejects.toThrow("too large")
  })

  test("a file that is not a picture, or is over 1 MB, is refused", async () => {
    await expect(normalizeEmoji(Buffer.from("hello, not a picture"))).rejects.toThrow("not a PNG")
    await expect(normalizeEmoji(new Uint8Array(1024 * 1024 + 1))).rejects.toThrow("limit is 1024 KB")
    await expect(normalizeEmoji(Buffer.from("%PDF-1.4"))).rejects.toThrow("not a PNG")
  })
})

describe("downloads", () => {
  const answer = (body: Uint8Array | string, headers: Record<string, string> = {}, status = 200) => new Response(body, { status, headers })
  const only = (response: Response) => async () => response

  test("only https URLs on public hosts are fetched", () => {
    expect(() => checkUrl("http://example.com/a.png")).toThrow("only https")
    expect(() => checkUrl("file:///etc/passwd")).toThrow("only https")
    expect(() => checkUrl("https://user:pw@example.com/a.png")).toThrow("login")
    for (const host of ["localhost", "127.0.0.1", "10.1.2.3", "192.168.0.9", "172.20.0.1", "169.254.169.254", "[::1]", "printer.local"]) expect([host, privateHost(host)]).toEqual([host, true])
    expect(privateHost("example.com")).toBe(false)
    expect(checkUrl("https://example.com/a.png").host).toBe("example.com")
  })

  test("a picture answer passes; a wrong content type or an oversize body does not", async () => {
    const ok = await fetchBytes({ url: "https://example.com/a.png", maxBytes: 1000, types: ["image/png"], fetcher: only(answer(png(8, 8), { "content-type": "image/png; charset=binary" })) })
    expect(ok.length).toBeGreaterThan(8)
    await expect(fetchBytes({ url: "https://example.com/a", maxBytes: 1000, types: ["image/png"], fetcher: only(answer("<html>", { "content-type": "text/html" })) })).rejects.toThrow("expected image/png")
    await expect(fetchBytes({ url: "https://example.com/a", maxBytes: 10, types: ["image/png"], fetcher: only(answer("x".repeat(100), { "content-type": "image/png" })) })).rejects.toThrow("over 0 KB")
    await expect(fetchBytes({ url: "https://example.com/a", maxBytes: 10, types: ["image/png"], fetcher: only(answer("x", { "content-type": "image/png", "content-length": "99999" })) })).rejects.toThrow("limit is")
  })

  test("a name that leads to a private address is refused, whatever it is called", async () => {
    const to = (...addresses: string[]) => async () => addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }))
    await expect(publicAddresses("cdn.example.com", to("93.184.216.34", "10.0.0.5"))).rejects.toThrow("private network")
    await expect(publicAddresses("cdn.example.com", to("::ffff:127.0.0.1"))).rejects.toThrow("private network")
    // A resolver that never answers does not outlast the download's own time limit.
    await expect(publicAddresses("cdn.example.com", () => new Promise(() => undefined), AbortSignal.timeout(20))).rejects.toThrow("timed out")
    expect(await publicAddresses("cdn.example.com", to("2606:2800:220:1::1", "93.184.216.34"))).toEqual(["93.184.216.34", "2606:2800:220:1::1"])
  })

  test("a redirect to http or to a private host is refused, one to https is followed", async () => {
    const redirect = (to: string) => answer("", { location: to }, 302)
    await expect(fetchBytes({ url: "https://example.com/a", maxBytes: 100, types: ["image/png"], fetcher: only(redirect("http://example.com/b")) })).rejects.toThrow("only https")
    await expect(fetchBytes({ url: "https://example.com/a", maxBytes: 100, types: ["image/png"], fetcher: only(redirect("https://127.0.0.1/b")) })).rejects.toThrow("private network")
    const calls: string[] = []
    const fetcher = async (url: string) => { calls.push(url); return calls.length === 1 ? redirect("https://cdn.example.com/b.png") : answer("ok", { "content-type": "image/png" }) }
    expect((await fetchBytes({ url: "https://example.com/a", maxBytes: 100, types: ["image/png"], fetcher })).length).toBe(2)
    expect(calls).toEqual(["https://example.com/a", "https://cdn.example.com/b.png"])
  })
})

describe("adding and removing", () => {
  test("a file is stored under its name and listed", async () => {
    const dir = temp()
    const file = path.join(dir, "src.png")
    writeFileSync(file, png())
    const added = await addEmoji({ dataDir: dir, name: "party_blob", source: file })
    expect(added).toMatchObject({ name: "party_blob", ext: "png", animated: false })
    expect(listEmojis(dir).emojis.map((emoji) => emoji.name)).toEqual(["party_blob"])
    expect(existsSync(path.join(dir, "emojis", "party_blob.png"))).toBe(true)
    expect(removeEmoji(dir, "party_blob")).toBe(true)
    expect(removeEmoji(dir, "party_blob")).toBe(false)
    expect(listEmojis(dir).emojis).toEqual([])
  })

  test("names follow Discord's rules, and a built-in or taken name is reported, not overwritten", async () => {
    const dir = temp()
    const file = path.join(dir, "src.png")
    writeFileSync(file, png())
    for (const name of ["a", "x".repeat(33), "Has_Caps", "with-dash", "sp ace"]) await expect(addEmoji({ dataDir: dir, name, source: file })).rejects.toThrow("not a valid name")
    await expect(addEmoji({ dataDir: dir, name: "fire", source: file })).rejects.toThrow("already a built-in")
    await addEmoji({ dataDir: dir, name: "mine", source: file })
    const before = readFileSync(path.join(dir, "emojis", "mine.png"))
    writeFileSync(file, png(16, 16))
    await expect(addEmoji({ dataDir: dir, name: "mine", source: file })).rejects.toThrow("already a custom emoji")
    expect(readFileSync(path.join(dir, "emojis", "mine.png")).equals(before)).toBe(true)
  })

  test("a file over 1 MB, a missing file and a non-picture are refused before anything is stored", async () => {
    const dir = temp()
    const big = path.join(dir, "big.png")
    writeFileSync(big, new Uint8Array(1024 * 1024 + 1))
    const text = path.join(dir, "note.png")
    writeFileSync(text, "not a picture at all")
    await expect(addEmoji({ dataDir: dir, name: "big", source: big })).rejects.toThrow("the limit is 1024 KB")
    await expect(addEmoji({ dataDir: dir, name: "note", source: text })).rejects.toThrow("not a PNG")
    await expect(addEmoji({ dataDir: dir, name: "gone", source: path.join(dir, "missing.png") })).rejects.toThrow()
    await expect(addEmoji({ dataDir: dir, name: "web", source: "http://example.com/a.png" })).rejects.toThrow("only https")
    expect(listEmojis(dir).emojis).toEqual([])
  })

  test("a picture downloaded over https is stored after its type and bytes check out", async () => {
    const dir = temp()
    const fetcher = async () => new Response(png(), { headers: { "content-type": "image/png" } })
    expect((await addEmoji({ dataDir: dir, name: "remote", source: "https://example.com/e.png", fetcher })).name).toBe("remote")
    const lying = async () => new Response("<html>not a picture</html>", { headers: { "content-type": "image/png" } })
    await expect(addEmoji({ dataDir: dir, name: "liar", source: "https://example.com/e.png", fetcher: lying })).rejects.toThrow("not a PNG")
  })
})

describe("packs", () => {
  test("a folder pack imports by file name, then exports and imports again as the same emoji", async () => {
    const dir = temp()
    const folder = path.join(dir, "cats")
    mkdirSync(folder)
    writeFileSync(path.join(folder, "Happy Cat.png"), png())
    writeFileSync(path.join(folder, "spin.gif"), gif())
    writeFileSync(path.join(folder, "fire.png"), png())
    writeFileSync(path.join(folder, "notes.txt"), "ignored")
    const imported = await importPack({ dataDir: dir, source: folder })
    expect(imported.pack).toBe("cats")
    expect(imported.added.sort()).toEqual(["happy_cat", "spin"])
    expect(imported.skipped.map((item) => item.name)).toEqual(["fire"])
    expect(listEmojis(dir).emojis.find((emoji) => emoji.name === "spin")).toMatchObject({ animated: true, pack: "cats" })

    const out = path.join(dir, "cats.zip")
    expect(exportPack({ dataDir: dir, pack: "cats", out })).toEqual({ out, count: 2 })
    expect(() => exportPack({ dataDir: dir, pack: "cats", out })).toThrow("already exists")
    expect(readZip(readFileSync(out)).map((entry) => entry.name).sort()).toEqual(["happy_cat.png", "pack.json", "spin.anim"])

    const other = temp()
    const again = await importPack({ dataDir: other, source: out, name: "copy" })
    expect(again).toMatchObject({ pack: "copy", skipped: [] })
    expect(again.added.sort()).toEqual(["happy_cat", "spin"])
    expect(listEmojis(other).emojis.find((emoji) => emoji.name === "spin")?.animated).toBe(true)
    await expect(importPack({ dataDir: other, source: out, name: "copy" })).rejects.toThrow("already exists")
  })

  test("a pack.json names the emoji and the pack, and a zip URL is fetched", async () => {
    const dir = temp()
    const manifest = { name: "party-pack", emojis: [{ name: "confetti", file: "img/c.png" }, { name: "missing", file: "nope.png" }] }
    const zip = writeZip([{ name: "pack.json", data: Buffer.from(JSON.stringify(manifest)) }, { name: "img/c.png", data: png() }])
    const fetcher = async () => new Response(zip, { headers: { "content-type": "application/zip" } })
    const result = await importPack({ dataDir: dir, source: "https://example.com/p.zip", fetcher })
    expect(result.pack).toBe("party-pack")
    expect(result.added).toEqual(["confetti"])
    expect(result.skipped).toEqual([{ name: "missing", reason: "the file is not in the pack" }])
    const notZip = async () => new Response("<html>", { headers: { "content-type": "application/zip" } })
    await expect(importPack({ dataDir: temp(), source: "https://example.com/p.zip", fetcher: notZip })).rejects.toThrow("not a zip")
  })

  test("removing a pack removes its emoji, and removing one emoji drops it from the pack", async () => {
    const dir = temp()
    const folder = path.join(dir, "set")
    mkdirSync(folder)
    for (const name of ["pk_one", "pk_two"]) writeFileSync(path.join(folder, `${name}.png`), png())
    await importPack({ dataDir: dir, source: folder })
    removeEmoji(dir, "pk_one")
    expect(listEmojis(dir).packs[0]!.emojis).toEqual(["pk_two"])
    // A pack left with no emoji still takes its name, so the list shows it.
    removeEmoji(dir, "pk_two")
    let shown = ""
    expect(await runEmojiCommand(parseEmojiCommand(["emoji", "list"])!, { dataDir: dir, out: { write: (text) => { shown += text } }, err: { write: () => undefined } })).toBe(0)
    expect(shown).toContain("no custom emoji")
    expect(shown).toContain("pack set: 0 emoji")
    expect(removePack(dir, "set")).toEqual([])
    expect(listEmojis(dir)).toEqual({ emojis: [], packs: [] })
    expect(() => removePack(dir, "set")).toThrow("no pack")
  })

  test("a zip with too many files or a bomb-sized entry is refused before it is unpacked", () => {
    const many = writeZip(Array.from({ length: 601 }, (_, i) => ({ name: `${i}.png`, data: new Uint8Array(1) })))
    expect(() => readZip(many)).toThrow("limit is 600")
    const bomb = writeZip([{ name: "big.png", data: new Uint8Array(2 * 1024 * 1024) }])
    expect(() => readZip(bomb)).toThrow("larger than 1024 KB")
    expect(() => readZip(Buffer.from("not a zip at all, just text, long enough to search"))).toThrow("not a zip")
  })

  test("a stored zip entry with a changed byte is refused by its checksum", () => {
    const zip = Buffer.from(writeZip([{ name: "pack.json", data: Buffer.from("{}") }]))
    expect(readZip(zip)).toHaveLength(1)
    zip[zip.indexOf("{}")] = "x".charCodeAt(0)
    expect(() => readZip(zip)).toThrow("checksum")
  })

  test("a pack name that climbs out of the packs folder is never read or removed", () => {
    const dir = temp()
    writeFileSync(path.join(dir, "settings.json"), "{}")
    expect(() => removePack(dir, "../../settings")).toThrow("no pack")
    expect(existsSync(path.join(dir, "settings.json"))).toBe(true)
  })
})

describe("the commands", () => {
  const run = async (argv: string[], dataDir: string) => {
    let out = "", err = ""
    const command = parseEmojiCommand(argv)
    const code = command ? await runEmojiCommand(command, { dataDir, out: { write: (text) => (out += text) }, err: { write: (text) => (err += text) } }) : -1
    return { code, out, err }
  }

  test("each form parses, a bad one says its usage, and other words are not this command", () => {
    expect(parseEmojiCommand(["emoji", "add", "party", "p.png"])).toEqual({ action: "add", name: "party", source: "p.png" })
    expect(parseEmojiCommand(["emoji", "rm", "party", "--dir", "/d"])).toEqual({ action: "rm", name: "party", dir: "/d" })
    expect(parseEmojiCommand(["emoji", "list", "--json"])).toEqual({ action: "list", json: true })
    expect(parseEmojiCommand(["emoji", "pack", "import", "./p", "--name", "mine"])).toEqual({ action: "pack-import", source: "./p", pack: "mine" })
    expect(parseEmojiCommand(["emoji", "pack", "export", "mine", "m.zip"])).toEqual({ action: "pack-export", pack: "mine", out: "m.zip" })
    expect(parseEmojiCommand(["emoji", "pack", "rm", "mine"])).toEqual({ action: "pack-rm", pack: "mine" })
    expect(parseEmojiCommand(["emoji", "add", "only-name"])).toMatchObject({ error: expect.stringContaining("usage") })
    expect(parseEmojiCommand(["emoji", "--help"])).toEqual({ help: true })
    expect(parseEmojiCommand(["emoji", "is", "a", "word", "in", "a", "prompt"])).toBeUndefined()
    expect(parseEmojiCommand(["status"])).toBeUndefined()
  })

  test("add, list and rm run end to end on a temporary data directory", async () => {
    const dir = temp()
    const file = path.join(dir, "e.png")
    writeFileSync(file, png())
    expect(await run(["emoji", "list"], dir)).toMatchObject({ code: 0, out: expect.stringContaining("no custom emoji") })
    expect(await run(["emoji", "add", "wavey", file], dir)).toMatchObject({ code: 0, out: expect.stringContaining("added :wavey:") })
    expect(await run(["emoji", "add", "wavey", file], dir)).toMatchObject({ code: 1, err: expect.stringContaining("already a custom emoji") })
    expect(JSON.parse((await run(["emoji", "list", "--json"], dir)).out).emojis[0].name).toBe("wavey")
    expect(await run(["emoji", "rm", "wavey"], dir)).toMatchObject({ code: 0 })
    expect(await run(["emoji", "rm", "wavey"], dir)).toMatchObject({ code: 1 })
  })

  test("the help names every command the parser accepts", () => {
    for (const word of ["add NAME", "rm NAME", "list", "pack import", "pack export", "pack rm"]) expect(EMOJI_USAGE).toContain(word)
    for (const line of EMOJI_USAGE.split("\n")) expect([line.length <= 80, line]).toEqual([true, line])
  })
})

describe("drawing", () => {
  const dataWith = async () => {
    const dir = temp()
    const file = path.join(dir, "e.png")
    writeFileSync(file, png())
    await addEmoji({ dataDir: dir, name: "blob", source: file })
    writeFileSync(file, gif())
    await addEmoji({ dataDir: dir, name: "spin", source: file })
    return dir
  }
  const line = (text: string): Line => [{ text }]
  const names = new Set(["blob", "spin"])
  const texts = (lines: Line[]) => lines.map((row) => row.map((span) => span.text).join(""))

  test("with pictures a custom :name: becomes two cells and a placement at its column", async () => {
    const scene = createEmojiScene({ dataDir: await dataWith() })
    const drawn = scene.lines({ lines: [line("hi :blob: and :fire: ok"), line("plain")], names, version: 1, pictures: true, at: 0 })
    expect(texts(drawn.lines)).toEqual(["hi    and :fire: ok", "plain"])
    const [placed] = drawn.placements(5)
    expect(placed).toMatchObject({ row: 5, col: 3, cols: 2, rows: 1 })
    expect(drawn.placements(0)).toHaveLength(1)
  })

  test("what is selected on a row with pictures is what is drawn there, and a picture copies as its name", async () => {
    const scene = createEmojiScene({ dataDir: await dataWith() })
    const row = line("hi :blob: big :blob: world")
    const pictures = scene.pictures(row, { names, version: 1 })
    const drawn = texts(scene.lines({ lines: [row], names, version: 1, pictures: true, at: 0 }).lines)[0]!
    const at = drawn.indexOf("world")
    expect(wordSpan(row[0]!.text, at, pictures)).toEqual([at, at + 5])
    expect(drawnCol(pictures, row[0]!.text.indexOf("world"))).toBe(at)
    const map = { width: 80, bodyTop: 0, body: [{ text: row[0]!.text, gutter: 0, pictures }], promptTop: 5, promptRows: 0, promptFirst: 0, promptInset: 0, promptLines: [] } as SelectionMap
    const copied = (from: number, to: number) => bodyText(map, { area: "body", moved: true, anchor: { row: 0, col: from }, focus: { row: 0, col: to } })
    expect(copied(at, at + 4)).toBe("world")
    expect(copied(0, at + 4)).toBe(row[0]!.text)
  })

  test("a picture replaced under its name is read again, and two that differ in one pixel are two pictures", async () => {
    const dir = await dataWith()
    const scene = createEmojiScene({ dataDir: dir })
    const key = (version: number) => scene.lines({ lines: [line(":blob:")], names, version, pictures: true, at: 0 }).placements(0)[0]!.key
    const pixels = solid(EMOJI_SIDE, EMOJI_SIDE, [1, 2, 3, 255])
    const put = () => writeFileSync(path.join(dir, "emojis", "blob.png"), encodeImagePng(pixels))
    put()
    const first = key(1)
    pixels.rgba[4] = 200
    put()
    expect(key(1)).toBe(first)
    expect(key(2)).not.toBe(first)
  })

  test("without pictures the text stays and turns muted; an unknown name is untouched", async () => {
    const scene = createEmojiScene({ dataDir: await dataWith() })
    const drawn = scene.lines({ lines: [line("a :blob: b :nope: c")], names, version: 1, pictures: false, at: 0 })
    expect(texts(drawn.lines)).toEqual(["a :blob: b :nope: c"])
    expect(drawn.lines[0]!.find((span) => span.text === ":blob:")?.fg).toBe("muted")
    expect(drawn.lines[0]!.find((span) => span.text.includes(":nope:"))?.fg).toBeUndefined()
    expect(drawn.placements(0)).toEqual([])
    expect(drawn.animated).toBe(false)
  })

  test("an animated emoji picks its frame by time and says it is animated", async () => {
    const scene = createEmojiScene({ dataDir: await dataWith() })
    const at = (ms: number) => scene.lines({ lines: [line(":spin:")], names, version: 1, pictures: true, at: ms })
    expect(at(0).animated).toBe(true)
    const key = (ms: number) => at(ms).placements(0)[0]!.key
    expect(key(0)).not.toBe(key(150))
    expect(key(0)).toBe(key(300))
    expect(frameAt({ frames: [solid(1, 1, [0, 0, 0, 0]), solid(1, 1, [0, 0, 0, 0])], delays: [100, 200] }, 250)).toBe(1)
  })

  test("the gate does nothing without custom emoji: no scene, no timer, same lines back", async () => {
    const dir = temp()
    let frames = 0
    const gate = createEmojiGate({ dataDir: dir, protocol: () => "kitty", requestFrame: () => frames++ })
    const lines = [line("hello :blob:")]
    expect(gate.lines(lines)).toBe(lines)
    expect(gate.animating).toBe(false)
    expect(frames).toBe(0)
    expect(gate.placements(0)).toEqual([])
  })

  test("outside the full tier the gate draws nothing and never reads the emoji folder, even with emoji added", async () => {
    const dir = await dataWith()
    let frames = 0
    let tier = "balanced"
    const gate = createEmojiGate({ dataDir: dir, enabled: () => tier === "full", protocol: () => "kitty", requestFrame: () => frames++ })
    const lines = [line(":spin: :blob:")]
    expect(gate.lines(lines)).toBe(lines)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(frames).toBe(0)
    expect(gate.animating).toBe(false)
    expect(gate.placements(0)).toEqual([])
    tier = "full"
    gate.lines(lines)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(frames).toBe(1)
    gate.stop()
  })

  test("the animation timer runs only while an animated emoji is on screen", async () => {
    const dir = await dataWith()
    let clock = 0
    let frames = 0
    const gate = createEmojiGate({ dataDir: dir, protocol: () => "kitty", requestFrame: () => frames++, now: () => clock })
    gate.lines([line(":spin:")])
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(frames).toBe(1)
    clock += 10
    gate.lines([line(":spin:")])
    expect(gate.animating).toBe(true)
    clock += 10
    gate.lines([line(":blob: only a still one")])
    expect(gate.animating).toBe(false)
    clock += 10
    gate.lines([line(":spin:")])
    expect(gate.animating).toBe(true)
    clock += 10
    gate.lines([line("nothing")])
    expect(gate.animating).toBe(false)
    gate.stop()
  })
})
