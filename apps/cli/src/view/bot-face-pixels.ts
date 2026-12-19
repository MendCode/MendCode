import type { BotShape } from "../../../../packages/packages/src/agents"
import { activeTheme, type Span } from "../ui/theme"
import { themeInk } from "../ui/theme-ink"
import type { Theme } from "../themes"
import { faceFrameCount, type FaceState } from "./bot-face-anim"
import type { EyeStyle, MouthStyle } from "./bot-face-image"

/**
 * Experimental bots: the pixel-art face drawn with half-block characters, the text a terminal that cannot draw images shows. It is the
 * same character as the generated picture (`bot-face-image.ts`): the body in the bot's color role, black eyes and a mouth for the state
 * (the picture's small sleep and thought marks do not fit in nine by eight pixels). A cell is two pixels stacked, so the 9 by 4 cells of a card are 9 by 8 pixels, which are square in a
 * cell that is twice as tall as wide. Pure data and arithmetic: the colors arrive resolved from the theme.
 */
export const PIXEL_COLS = 9
export const PIXEL_ROWS = 8

/** Nothing, the body, or the ink of the eyes and mouth. */
export type Pixel = 0 | 1 | 2
export type PixelGrid = Pixel[][]
type Point = readonly [number, number]

/**
 * The body of each shape, one string a row of pixels. Nine by eight pixels is small, so every body keeps the face rows wide enough that
 * no eye or mouth pixel ever sits on the outline: a face drawn on the edge reads as a broken shape.
 */
const BODIES: Record<BotShape, readonly string[]> = {
  circle: ["..#####..", ".#######.", "#########", "#########", "#########", "#########", ".#######.", "..#####.."],
  square: [".#######.", "#########", "#########", "#########", "#########", "#########", "#########", ".#######."],
  hexagon: ["...###...", ".#######.", "#########", "#########", "#########", "#########", ".#######.", "...###..."],
  diamond: ["...###...", "..#####..", ".#######.", "#########", "#########", ".#######.", "..#####..", "...###..."],
  triangle: ["....#....", "...###...", "..#####..", ".#######.", "#########", "#########", "#########", "#########"],
}

/** The row of the eyes and of the mouth; a triangle is narrow at the top, so its face sits lower. */
const GEOMETRY: Record<BotShape, { eye: number; mouth: number }> = {
  circle: { eye: 3, mouth: 5 },
  square: { eye: 3, mouth: 5 },
  hexagon: { eye: 3, mouth: 5 },
  diamond: { eye: 3, mouth: 5 },
  triangle: { eye: 4, mouth: 6 },
}

export type PixelFaceInput = { shape: BotShape; eyes: EyeStyle; mouth: MouthStyle; state: FaceState; frame: number }

/** The left eye's pixels; the right eye is its mirror. */
function leftEye({ state, eyes }: Pick<PixelFaceInput, "state" | "eyes">, row: number, droop: number): Point[] {
  if (state === "sleeping") return [[2, row + droop], [3, row + droop]]
  if (state === "problem") return [[2, row], [3, row + 1]]
  if (state === "listening") return eyes === "round" ? [[3, row - 1], [2, row], [3, row]] : [[2, row - 1], [3, row - 1], [2, row], [3, row]]
  // A thinker looks up.
  const at = state === "thinking" ? row - 1 : row
  return eyes === "round" ? [[2, at]] : eyes === "diamond" ? [[2, at - 1], [2, at]] : [[2, at], [3, at]]
}

function mouthPixels({ state, mouth, frame }: Pick<PixelFaceInput, "state" | "mouth" | "frame">, row: number, droop: number): Point[] {
  const flat: Point[] = [[3, row], [4, row], [5, row]]
  if (state === "talking") return frame === 0 ? [...flat, [3, row + 1], [4, row + 1], [5, row + 1]] : [[4, row], [4, row + 1]]
  if (state === "waiting") return [[2, row], [4, row], [6, row]]
  // A thinker's mouth slides to one side every other frame.
  if (state === "thinking" && frame === 1) return [[5, row], [6, row]]
  if (state === "problem") return [[4, row], [3, row + 1], [5, row + 1]]
  // A sleeper's head droops: the eyes and the mouth sit one pixel lower, with a pixel of body between them; the mouth breathes.
  if (state === "sleeping") return frame === 0 ? flat.map(([x, y]): Point => [x, y + droop]) : [[4, row + droop]]
  if (mouth === "flat") return flat
  return mouth === "small" ? [[4, row]] : [[3, row], [5, row], [4, row + 1]]
}

/** The face as a grid of pixels (0 nothing, 1 body, 2 ink). The same input always gives the same grid. */
export function pixelFace(input: PixelFaceInput): PixelGrid {
  const body = BODIES[input.shape]
  const grid: PixelGrid = body.map((row) => [...row].map((char): Pixel => (char === "#" ? 1 : 0)))
  const frame = input.frame % faceFrameCount(input.state)
  const { eye, mouth } = GEOMETRY[input.shape]
  const solid = (x: number, y: number) => body[y]?.[x] === "#"
  // Ink only inside the body: a pixel next to the outside would bite a hole in the outline.
  const ink = ([x, y]: Point) => {
    if (solid(x, y) && solid(x - 1, y) && solid(x + 1, y) && solid(x, y - 1) && solid(x, y + 1)) grid[y]![x] = 2
  }
  // A sleeper's face sits a pixel lower when the body has a row of its own below the mouth; a triangle has none to spare, so it sleeps in place.
  const droop = input.state === "sleeping" && solid(4, mouth + 2) ? 1 : 0
  for (const point of leftEye(input, eye, droop)) {
    ink(point)
    ink([PIXEL_COLS - 1 - point[0], point[1]])
  }
  mouthPixels({ ...input, frame }, mouth, droop).forEach(ink)
  return grid
}

/** The colors of a face, already resolved from the theme: `body` for the shape and `pen` for the eyes and mouth. */
export type PixelPalette = { body: string; pen: string }

const luminance = (hex: string) => (0.2126 * Number.parseInt(hex.slice(1, 3), 16) + 0.7152 * Number.parseInt(hex.slice(3, 5), 16) + 0.0722 * Number.parseInt(hex.slice(5, 7), 16)) / 255

/** Black ink, or white when the body is too dark for black to read: the rule of the generated picture. */
export const penFor = (body: string, theme: Pick<Theme, "colors"> = activeTheme()): string => (luminance(body) < 0.18 ? themeInk(theme).light : themeInk(theme).dark)

/** One cell from the two pixels stacked in it. */
function cell({ top, bottom, palette }: { top: Pixel; bottom: Pixel; palette: PixelPalette }): Span {
  const color = (pixel: Pixel) => (pixel === 2 ? palette.pen : palette.body)
  if (top === 0 && bottom === 0) return { text: " " }
  if (top === bottom) return { text: "█", fgHex: color(top) }
  if (top === 0) return { text: "▄", fgHex: color(bottom) }
  if (bottom === 0) return { text: "▀", fgHex: color(top) }
  return { text: "▀", fgHex: color(top), bgHex: color(bottom) }
}

/** Neighbouring cells with the same colors become one span. */
function joined(cells: Span[]): Span[] {
  const spans: Span[] = []
  for (const next of cells) {
    const tail = spans[spans.length - 1]
    if (tail && tail.fgHex === next.fgHex && tail.bgHex === next.bgHex) tail.text += next.text
    else spans.push({ ...next })
  }
  return spans
}

/** The grid as terminal rows of half blocks: two pixel rows to a text row. */
export function halfBlockText({ grid, palette }: { grid: PixelGrid; palette: PixelPalette }): Span[][] {
  const lines: Span[][] = []
  for (let y = 0; y < grid.length; y += 2) {
    lines.push(joined(grid[y]!.map((top, x) => cell({ top, bottom: grid[y + 1]?.[x] ?? 0, palette }))))
  }
  return lines
}

type Cell = "none" | "top" | "bottom" | "both"
/** The two-cell icon: two cells of two pixels cannot hold a shape, so they hold the state, each state with its own pair of blocks. */
const ICON: Record<FaceState, readonly (readonly [Cell, Cell])[]> = {
  sleeping: [["bottom", "bottom"], ["bottom", "none"]],
  listening: [["top", "top"]],
  thinking: [["top", "both"], ["both", "top"]],
  talking: [["bottom", "top"], ["top", "bottom"]],
  waiting: [["none", "bottom"]],
  problem: [["none", "none"]],
}

export function iconSpans({ state, frame, palette }: { state: FaceState; frame: number; palette: PixelPalette }): Span[] {
  const frames = ICON[state]
  const pair = frames[frame % frames.length]!
  const pixels: Record<Cell, [Pixel, Pixel]> = { none: [1, 1], top: [2, 1], bottom: [1, 2], both: [2, 2] }
  return joined(pair.map((kind) => cell({ top: pixels[kind][0], bottom: pixels[kind][1], palette })))
}
