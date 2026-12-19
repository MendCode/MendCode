import type { Settings } from "@mendcode/protocol"
import { sidebarSectionsOf, type TuiProfile } from "../../view/tui-profile"

/**
 * Bots are a normal feature (docs/agents.md): nothing about them loads until one exists. This file is all the gate there is; it stays
 * tiny so the start-up graph holds it and the bots module (sidebar-bots.ts, bots.ts) stays out until `botsShown` says so.
 */
type Gate = { settingsNow: Pick<Settings, "experimental">; tuiProfile: Pick<TuiProfile, "sidebarLayout" | "sidebarSections">; botsKnown?: boolean }

/**
 * The Bots section is hidden: by the old switch written as `experimental.bots: false`, or by a sidebar sections list (`sidebarSections`)
 * that leaves `bots` out. The `/bot` command works either way.
 */
export function botsHidden(state: Gate): boolean {
  if (state.settingsNow.experimental?.bots === false) return true
  return state.tuiProfile.sidebarSections !== "" && !sidebarSectionsOf(state.tuiProfile).includes("bots")
}

/** Whether the bots show now: not hidden, and one exists (found at start, made or listed here, or the old `experimental.bots: true`). */
export const botsShown = (state: Gate): boolean => !botsHidden(state) && (state.botsKnown === true || state.settingsNow.experimental?.bots === true)

/**
 * Whether `/customize` lists the sidebar's bot rows (`sidebarLayout`, `sidebarSections`): one fact for what it draws and for what its
 * keys and search can reach, so a row on screen is always reachable.
 */
export const customizeShowsBots = (state: Gate, extensionSections: boolean): boolean => botsShown(state) || state.tuiProfile.sidebarSections !== "" || extensionSections
