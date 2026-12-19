import type { Theme } from "../themes"

const channel = (hex: string, at: number) => Number.parseInt(hex.slice(at, at + 2), 16)
const luminance = (hex: string) => (0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5)) / 255
const valid = (hex: string | undefined): hex is string => !!hex && /^#[0-9a-f]{6}$/i.test(hex)

/**
 * The darkest and lightest ink a theme itself offers, for drawings that need a dark or a light end (a pen over a body, a shade
 * mixed into a color): its `background` and `text` roles, the darker one first. A theme whose roles are not plain `#rrggbb` falls
 * back to black and white, which are only the extremes, never a color of the page.
 */
export function themeInk(theme: Pick<Theme, "colors">): { dark: string; light: string } {
  const { background, text } = theme.colors
  if (!valid(background) || !valid(text)) return { dark: "#000000", light: "#ffffff" }
  return luminance(background) <= luminance(text) ? { dark: background, light: text } : { dark: text, light: background }
}
