import { glyphModeOf, marksFor, type Line } from "../ui/theme"
import { onColor } from "./panel-box"
import { buttonId } from "./sidebar"
import type { ButtonSpan } from "./sidebar-buttons"
import type { TuiProfile } from "./tui-profile"
import { lineWidth } from "./wrap"

const tabs = [
  { id: buttonId("sidebar.all"), label: "All", icon: "\uf03a" },
  { id: buttonId("sidebar.recent"), label: "Recent", icon: "\uf017" },
  { id: buttonId("sidebar.search"), label: "Search", icon: "\uf002" },
]

/** The same cell boundaries drive the tab faces, the rule and pointer hits. */
export function sidebarTabs(width: number, style: TuiProfile["sidebarTabStyle"], recent: boolean, picked?: string, ascii?: boolean) {
  const mode = glyphModeOf(marksFor(ascii))
  const line: Line = [], rule: Line = [], spans: ButtonSpan[] = []
  const active = recent ? 1 : 0
  for (const [i, tab] of tabs.entries()) {
    const from = Math.floor(width * i / 3), to = Math.floor(width * (i + 1) / 3)
    const selected = i === active
    const filled = style === "segments" || style === "powerline"
    const color = selected && filled ? onColor("primary") : { fg: selected ? "primary" as const : "muted" as const, ...(filled || (selected && style === "open") ? { bg: "element" as const } : {}) }
    const divider = style === "slashes" ? "/" : style === "powerline" ? mode === "nerd" ? "\ue0b0" : ">" : mode === "ascii" ? "|" : "│"
    const split = i > 0 && style !== "brackets" && to - from > 1
    if (split) line.push({ text: divider, fg: style === "powerline" && i - 1 === active ? "primary" : "muted" })
    const room = to - from - Number(split)
    const bracket = selected && style === "brackets" && room >= tab.label.length + 2
    const available = room - (bracket ? 2 : 0)
    const full = `${tab.icon} ${tab.label}`
    const label = mode === "nerd" && lineWidth([{ text: full }]) <= available ? full : tab.label.slice(0, available)
    const text = bracket ? `[${label}]` : label
    const gap = room - lineWidth([{ text }])
    line.push({ ...color, text: " ".repeat(Math.floor(gap / 2)) + text + " ".repeat(Math.ceil(gap / 2)), bold: selected, underline: picked === tab.id })
    const stroke = selected && style === "open" ? " " : mode === "ascii" ? "-" : selected ? "━" : "─"
    rule.push({ text: stroke.repeat(to - from), fg: selected ? "primary" : "muted", dim: !selected })
    spans.push({ id: tab.id, from, to })
  }
  return { line, rule, spans }
}
