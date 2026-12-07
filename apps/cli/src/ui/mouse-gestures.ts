import type { MouseGesture } from "./keymap"

const SGR = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/

/**
 * The gesture a raw SGR mouse report is, for `keybindings.json` → `mouse`: a right or middle press, a sideways wheel step, or a
 * left press on the top bar's row or the last row. Pure; undefined for every other report (moves, releases, drags, the vertical wheel).
 */
export function mouseGesture(key: string, screen: { height: number }): MouseGesture | undefined {
  const match = SGR.exec(key)
  if (!match || match[4] !== "M") return undefined
  const button = Number(match[1])
  // Bits 4, 8 and 16 are shift, alt and ctrl; 32 marks a drag or a move, which is no gesture.
  if (button & 32) return undefined
  const plain = button & ~(4 | 8 | 16)
  if (plain === 2) return "right-click"
  if (plain === 1) return "middle-click"
  if (plain === 66) return "wheel-left"
  if (plain === 67) return "wheel-right"
  if (plain !== 0) return undefined
  const row = Number(match[3]) - 1
  return row === 0 ? "click:topbar" : row === screen.height - 1 ? "click:footer" : undefined
}
