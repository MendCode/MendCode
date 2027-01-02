import type { ColorName } from "../ui/theme"
import { buildGraph, Placer, type Graph, type GraphEdge, type GraphNode, type Layout, type PlacedEdge, type PlacedNode, type Rect } from "./ascii-graph"

/**
 * The whole-graph layout of the Graph tab: the canvas is split into one zone per group, each with the group's name in
 * the middle and its nodes on a ring around it, labels outward, a dotted spoke to each. Links cross between zones.
 * Pure and deterministic; `renderGraph` draws it like any other layout.
 */
export type GraphGroup = { id: string; label: string; tone: ColorName; members: string[] }

const GROUP_ID = "group:"
/** Cells between two zones, and the least a zone needs to hold a name and readable labels. */
const ZONE_GAP = 2
const ZONE_WIDTH = 26
const ZONE_HEIGHT = 3
/** A label longer than this adds nothing the Memory panel does not show. */
const LABEL_MAX = 40
/** From this many cells a label says what the memory is about; past it, zones side by side are worth more than longer labels. */
const LABEL_ENOUGH = 14

type Zone = { group: GraphGroup; rect: Rect }

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value))
/** Cells from a zone's center to the dots at the ring's widest row. */
const ringRadius = (width: number) => clamp(Math.round(width * 0.11), 3, 10)
const labelRoom = (width: number) => Math.floor(width / 2) - ringRadius(width) - 2

/** How many columns of zones show the most nodes; between equals, the one with readable labels, then the widest spread. */
function zoneColumns(groups: GraphGroup[], rect: Rect): { columns: number; shown: number } {
  let best = { columns: 1, shown: Math.min(groups.length, Math.max(1, Math.floor(rect.h / ZONE_HEIGHT))), score: -1 }
  for (let columns = 1; columns <= groups.length; columns++) {
    const width = Math.floor((rect.w - ZONE_GAP * (columns - 1)) / columns)
    if (columns > 1 && width < ZONE_WIDTH) break
    const rows = Math.min(Math.ceil(groups.length / columns), Math.max(1, Math.floor(rect.h / ZONE_HEIGHT)))
    const shown = Math.min(groups.length, rows * columns)
    const capacity = 2 * (Math.floor(rect.h / rows) - 1)
    const fitting = groups.slice(0, shown).reduce((sum, group) => sum + Math.min(group.members.length, capacity), 0)
    const score = fitting * 100 + Math.min(LABEL_ENOUGH, labelRoom(width))
    if (score >= best.score) best = { columns, shown, score }
  }
  return best
}

/** Rows of zones, each as tall as its fullest group asks for. */
function zones(groups: GraphGroup[], rect: Rect): Zone[] {
  const { columns, shown } = zoneColumns(groups, rect)
  const rows: GraphGroup[][] = []
  for (let index = 0; index < shown; index += columns) rows.push(groups.slice(index, Math.min(shown, index + columns)))
  const weights = rows.map((row) => Math.sqrt(Math.max(...row.map((group) => group.members.length)) + 1))
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  const spare = Math.max(0, rect.h - rows.length * ZONE_HEIGHT)
  const out: Zone[] = []
  let y = rect.y
  rows.forEach((row, index) => {
    const height = index === rows.length - 1 ? rect.y + rect.h - y : Math.min(rect.y + rect.h - y, ZONE_HEIGHT + Math.floor((spare * weights[index]!) / total))
    const width = Math.floor((rect.w - ZONE_GAP * (row.length - 1)) / row.length)
    row.forEach((group, column) => out.push({ group, rect: { x: rect.x + column * (width + ZONE_GAP), y, w: width, h: height } }))
    y += height
  })
  return out
}

/** The group's name in the middle of its zone, then its nodes alternating right and left down the ring. Returns the spokes. */
function placeZone(placer: Placer, { group, rect }: Zone): PlacedEdge[] {
  const cx = rect.x + Math.floor(rect.w / 2)
  const cy = rect.y + Math.floor((rect.h - 1) / 2)
  const hub = placer.place({ id: GROUP_ID + group.id, x: cx, y: cy, side: "center", maxLabel: rect.w - 2, rect, ring: 0 })
  if (!hub) return []
  const radius = ringRadius(rect.w)
  const maxLabel = Math.min(LABEL_MAX, labelRoom(rect.w))
  const sides = { right: group.members.filter((_, index) => index % 2 === 0), left: group.members.filter((_, index) => index % 2 === 1) }
  const spokes: PlacedEdge[] = []
  for (const side of ["right", "left"] as const) {
    const ids = sides[side]
    // A small group stays a close ring instead of stretching over its zone.
    const reach = Math.min(Math.floor((rect.h - 1) / 2), Math.max(1, Math.ceil(ids.length * 1.5)))
    ids.forEach((id, index) => {
      const offset = Math.round(-reach + ((index + 0.5) * (2 * reach + 1)) / ids.length - 0.5)
      // The name sits on the middle row: that row belongs to it.
      const row = offset === 0 ? (index % 2 === 0 ? -1 : 1) : offset
      const out = Math.max(2, Math.round(radius * Math.sqrt(Math.max(0, 1 - (row / (reach + 1)) ** 2))))
      const node = placer.place({ id, x: side === "right" ? cx + out : cx - out, y: cy + row, side, maxLabel, rect, ring: 1 })
      if (node) spokes.push({ from: hub.id, to: id, directed: false, tone: group.tone, style: "dotted" })
    })
  }
  return spokes
}

function layoutIn(graph: Graph, groups: GraphGroup[], width: number, height: number): Layout {
  const placer = new Placer(graph)
  const spokes = width >= 4 && height >= 1 ? zones(groups, { x: 0, y: 0, w: width, h: height }).flatMap((zone) => placeZone(placer, zone)) : []
  const named: PlacedNode[] = []
  const nodes: PlacedNode[] = []
  for (const node of placer.placed) (node.id.startsWith(GROUP_ID) ? named : nodes).push(node)
  const ids = new Set(nodes.map((node) => node.id))
  const center = nodes.reduce<PlacedNode | undefined>((best, node) => (best && best.degree >= node.degree ? best : node), undefined)?.id
  return {
    nodes,
    groups: named,
    edges: [...spokes, ...graph.edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to))],
    width,
    height,
    hidden: groups.reduce((sum, group) => sum + group.members.length, 0) - nodes.length,
    ...(center ? { center } : {}),
  }
}

/** Every node inside its group, most connected first; what does not fit is counted in `hidden`, with a row reserved to say so. */
export function groupedLayout(input: { nodes: GraphNode[]; edges: GraphEdge[]; groups: GraphGroup[]; width: number; height: number }): Layout {
  const width = Math.max(0, Math.floor(input.width))
  const height = Math.max(0, Math.floor(input.height))
  const known = new Set(input.nodes.map((node) => node.id))
  const hubs: GraphNode[] = input.groups.map((group) => ({ id: GROUP_ID + group.id, label: group.label, tone: group.tone }))
  const graph = buildGraph([...input.nodes, ...hubs], input.edges)
  const groups = input.groups.map((group) => ({ ...group, members: group.members.filter((id) => known.has(id)).sort((a, b) => graph.degree(b) - graph.degree(a)) })).filter((group) => group.members.length > 0)
  if (groups.length === 0) return { nodes: [], edges: [], width, height, hidden: 0 }
  const full = layoutIn(graph, groups, width, height)
  return full.hidden === 0 || height < 4 ? full : layoutIn(graph, groups, width, height - 1)
}
