import type { Line } from "../ui/theme"

/** A card floating over the transcript, its bottom just above the prompt (`/fetch`): its rows, where they go, and how many of its lines show. */
export type AsideCard = { rows: Line[]; top: number; left: number; lines: number; visible: number }
