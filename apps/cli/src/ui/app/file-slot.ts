import { rightBarCells } from "../../view/right-bar"
import type { AppState } from "./context"
import { blueprintShown } from "./blueprint-slot"

/**
 * Where the right slot stands while a file is open (docs/file-viewer.md). Small and eager: the layout, the keys and the chrome ask it
 * every frame, so none of them loads the viewer to find out that no file is open.
 */

/** The user gave the side chat a place in the right panel (a `sidechat` widget); anywhere else, and while a Blueprint has the panel, it is the card in the prompt's place. */
const sidePlaced = (state: AppState): boolean => !blueprintShown(state) && state.tuiProfile.rightSidebar && state.tuiProfile.sidebarWidgets.some((widget) => widget.type === "sidechat")

/** The right panel, the side chat or a widget of an extension has the slot (or would, if no file were open). */
export const panelWanted = (state: AppState): boolean =>
  !!(blueprintShown(state) || sidePlaced(state) && state.sideChats.get(state.sessionId)?.open || state.ext?.hasWidgets("sidebar") || state.tuiProfile.rightSidebar && state.tuiProfile.sidebarWidgets.length > 0)

/** The open file is what the right slot draws now (not the panel, and not the `file` page of a narrow terminal). */
export const fileInSlot = (state: AppState): boolean => {
  const file = state.fileViewer
  return !!file && !file.page && (file.showing === "file" || !panelWanted(state))
}

/** The side chat holds the slot and was made large (its size button or ctrl+g): the cells the left list takes beside it. */
export const sideChatWide = (state: AppState): number | undefined => {
  const chat = state.sideChats.get(state.sessionId)
  return chat?.open && chat.wide === true && sidePlaced(state) && !fileInSlot(state) ? state.leftListCells ?? 0 : undefined
}

/** The cells the right slot takes at `width`, or 0 when it does not fit. */
export const slotCells = (state: AppState, width: number): number =>
  rightBarCells({ columns: width, setting: state.tuiProfile.sidebarWidth, collapsed: state.rightBarCollapsed, wide: sideChatWide(state) }).cells

/** The side chat shows in the right panel at `width`: it has a place there and the panel fits. Otherwise it is the card. */
export const sideInPanel = (state: AppState, width: number): boolean => sidePlaced(state) && slotCells(state, width) > 0
