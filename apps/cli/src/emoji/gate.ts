import { readdirSync, statSync } from "node:fs"
import path from "node:path"
import type { ImagePlacement } from "../ui/image-layer"
import type { Line } from "../ui/theme"
import type { ImageProtocol } from "../pets/detect"

/** How often the emoji folder is looked at while the terminal draws: one `stat` this often, nothing in between. */
const CHECK_MS = 3_000
/** The pace of an animated emoji on screen. */
const TICK_MS = 125
const FILE = /^([a-z0-9_]{2,32})\.(?:png|anim)$/

/**
 * What the terminal asks for to draw custom emoji: the transcript's lines (`:name:` of an emoji you added becomes a picture cell) and the
 * pictures to lay over them. It costs a `stat` every few seconds and nothing else until a custom emoji exists; the drawing code
 * (`render.ts`) loads only then. An animation timer runs only while an animated emoji was in the last frame drawn.
 */
export function createEmojiGate(options: { dataDir?: string | undefined; /** The tier has custom emoji (`custom_emoji`); while false the folder is never looked at. Default: on. */ enabled?: () => boolean; protocol: () => ImageProtocol | "off" | undefined; requestFrame: () => void; now?: () => number }) {
  const now = options.now ?? Date.now
  const root = options.dataDir ? path.join(options.dataDir, "emojis") : undefined
  let names: ReadonlySet<string> = new Set()
  let version = 0
  let stamp = -1
  let checkedAt = -Infinity
  let scene: Promise<import("./render").EmojiScene> | undefined
  let ready: import("./render").EmojiScene | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let drawnAt = 0
  /** Whether the last frame drew names as pictures. */
  let drawing = false
  let placed: (top: number) => ImagePlacement[] = () => []

  function refresh() {
    if (!root || now() - checkedAt < CHECK_MS) return
    checkedAt = now()
    let mtime = 0
    try { mtime = statSync(root).mtimeMs } catch { mtime = 0 }
    if (mtime === stamp) return
    stamp = mtime
    version++
    try { names = new Set(readdirSync(root).flatMap((file) => FILE.exec(file)?.[1] ?? [])) } catch { names = new Set() }
  }
  function stopTimer() {
    if (timer) clearInterval(timer)
    timer = undefined
  }
  function startTimer() {
    if (timer) return
    timer = setInterval(() => {
      // Nothing of the chat was drawn for a while (another page is open): the animation ends with it.
      if (now() - drawnAt > 1_000) return stopTimer()
      options.requestFrame()
    }, TICK_MS)
    timer.unref?.()
  }

  return {
    /** `lines` with the `:name:` of custom emoji replaced; the same array when there is none to draw. */
    lines(lines: Line[]): Line[] {
      placed = () => []
      drawing = false
      if (options.enabled && !options.enabled()) { stopTimer(); return lines }
      refresh()
      if (!names.size) { stopTimer(); return lines }
      if (!ready) {
        if (!scene) {
          scene = import("./render").then((module) => ready = module.createEmojiScene({ dataDir: options.dataDir! }))
          void scene.then(() => options.requestFrame()).catch(() => { names = new Set() })
        }
        return lines
      }
      drawnAt = now()
      const protocol = options.protocol()
      drawing = protocol === "kitty" || protocol === "iterm2"
      const drawn = ready.lines({ lines, names, version, pictures: drawing, at: now() })
      placed = drawn.placements
      if (drawn.animated) startTimer(); else stopTimer()
      return drawn.lines
    },
    /** The cells of a row, as laid out, that the last `lines` call drew as a picture of two cells; undefined when there is none. */
    pictures(line: Line): ReadonlyArray<{ from: number; to: number }> | undefined {
      if (!ready || !drawing) return undefined
      const found = ready.pictures(line, { names, version })
      return found.length ? found : undefined
    },
    /** The pictures of the last `lines` call, `top` rows down the screen. */
    placements: (top: number): ImagePlacement[] => placed(top),
    /** Whether the animation timer runs (for tests). */
    get animating() { return timer !== undefined },
    stop: stopTimer,
  }
}
export type EmojiGate = ReturnType<typeof createEmojiGate>
