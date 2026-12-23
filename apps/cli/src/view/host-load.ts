import type { GlobalEvent } from "@mendcode/protocol"

/** What the daemon last said about this machine (`host.load`, docs/host-load.md). */
export type HostLoadView = Pick<Extract<GlobalEvent, { type: "host.load" }>, "kinds" | "cores" | "load" | "top">

const MAX_TITLE = 32

/** The one line above the prompt while the machine cannot keep up: what is short, and what uses the most. */
export function hostLoadLine({ kinds, cores, load, top }: HostLoadView): string {
  const problems = kinds.map((kind) => kind === "cpu" ? `computer overloaded${load !== undefined ? ` (load ${load} on ${cores} cores)` : ""}`
    : kind === "memory" ? "computer almost out of memory" : kind === "heat" ? "computer hot and slowed down" : "disk almost full")
  const title = top?.title && top.title.length > MAX_TITLE ? `${top.title.slice(0, MAX_TITLE - 1).trimEnd()}…` : top?.title
  return [...problems, ...(top ? [`most used by ${title ? `«${title}» (${top.name})` : top.name}`] : [])].join(" · ")
}
