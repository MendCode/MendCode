import { attachmentLabel, formatAttachmentBytes, liveAttachments, type PendingAttachment } from "../../view/attachments"
import { previewRoom, renderImagePreview, type ImagePreviewCard } from "../../view/image-preview"
import { cells } from "../../view/wrap"
import { DEFAULT_CELL_PIXELS } from "../../pets/frames"
import { fitImage, keptSize } from "../image-fit"
import type { ImagePlacement } from "../image-layer"
import type { AppContext } from "./context"

type PendingImage = Extract<PendingAttachment, { kind: "image" }>

/** How long the card stays after a paste when nothing is typed; on its token (cursor or pointer) it stays as long as that lasts. */
export const PREVIEW_LINGER_MS = 8000

/**
 * The preview of an image waiting in the prompt (docs/attachments.md "Preview a pasted image"). It shows right after the paste, until the
 * text or the cursor changes or `PREVIEW_LINGER_MS` pass, and while the cursor or the mouse is on the image's token. Loaded with the
 * first image a prompt holds.
 */
export function createImagePreview(ctx: AppContext) {
  const { input, state, editor, requestFrame } = ctx
  let pasted: { image: PendingImage; text: string; cursor: number } | undefined
  let hovered: string | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  const images = () => liveAttachments(state.attachments, editor.text).filter((item): item is PendingImage => item.kind === "image")

  /** An image was just added, with the prompt as it was right after it. */
  function added(image: PendingImage, at: { text: string; cursor: number }) {
    pasted = { image, ...at }
    clearTimeout(timer)
    timer = setTimeout(() => { pasted = undefined; requestFrame() }, PREVIEW_LINGER_MS)
    timer.unref?.()
    requestFrame()
  }

  /** The label of the token under a screen cell of the chat column. */
  function labelAt(row: number, col: number): string | undefined {
    const map = state.selectionMap
    if (!map || row < map.promptTop || row >= map.promptTop + map.promptRows) return undefined
    const line = map.promptLines[map.promptFirst + row - map.promptTop]
    if (!line) return undefined
    let left = map.promptInset
    let index = line.start
    for (const cell of cells(line.text)) {
      if (col >= left && col < left + cell.width) return labelOver(index, index + 1)
      left += cell.width
      index++
    }
    return undefined
  }

  /** The image token that holds graphemes [from, to) of the prompt, or touches the cursor when both are the same offset. */
  function labelOver(from: number, to: number): string | undefined {
    const span = editor.tokens.find((token) => token.start <= from && to <= token.end)
    if (!span) return undefined
    const label = [...new Intl.Segmenter().segment(editor.text)].slice(span.start, span.end).map((part) => part.segment).join("")
    return images().some((image) => image.label === label) ? label : undefined
  }

  function hover(row: number, col: number) {
    const label = state.attachments.length ? labelAt(row, col) : undefined
    if (label === hovered) return
    hovered = label
    requestFrame()
  }

  function current(): PendingImage | undefined {
    const live = images()
    if (!live.length) return undefined
    if (pasted && (pasted.text !== editor.text || pasted.cursor !== editor.cursorOffset)) pasted = undefined
    const label = hovered ?? (pasted ? undefined : labelOver(editor.cursorOffset, editor.cursorOffset))
    return (label ? live.find((image) => image.label === label) : undefined) ?? (pasted && live.includes(pasted.image) ? pasted.image : undefined)
  }

  /** The card to draw with its bottom at `bottom`, and the picture over it once it is decoded. */
  function card({ width, bottom, separator }: { width: number; bottom: number; separator: string }): (ImagePreviewCard & { placement?: ImagePlacement }) | undefined {
    const image = current()
    if (!image) return undefined
    const pending = liveAttachments(state.attachments, editor.text)
    const name = /^\[(Image #\d+)/.exec(attachmentLabel(pending, pending.indexOf(image)))?.[1] ?? image.name
    const facts = { name, mime: image.ref.mime, size: formatAttachmentBytes(image.ref.bytes), ...(image.width && image.height ? { width: image.width, height: image.height } : {}) }
    const cards = state.imageCards
    const status = cards?.pending(state.sessionId, image.ref.sha256)
    const room = status === "loading" || status === "ready" ? previewRoom({ width, bottom }) : undefined
    // The box takes its final size from the size the paste told, so it does not grow when the picture arrives.
    const box = !room ? undefined : cards!.images.slot(image.ref.sha256, room.cols, room.rows)
      ?? (image.width && image.height ? fitImage({ source: keptSize({ width: image.width, height: image.height }), maxCols: room.cols, maxRows: room.rows, cell: state.imageCellPixels ?? DEFAULT_CELL_PIXELS }) : undefined)
    const drawn = renderImagePreview({ facts, picture: box && { cols: box.cols, rows: box.rows }, width, bottom, separator })
    const at = drawn?.picture
    const picture = at && status === "ready" ? cards!.place({ sha256: image.ref.sha256, cols: at.cols, rows: at.rows }) : undefined
    return drawn && { ...drawn, ...(at && picture ? { placement: { slot: "prompt:preview", key: image.ref.sha256, image: picture, ...at } } : {}) }
  }

  /** Whether the picture can be drawn at all: only then is the module that decodes it worth loading. */
  const draws = () => !input.remote && input.screen.inline !== true && (input.screen.imageProtocol ?? "off") !== "off"

  return { added, hover, card, draws, wanted: () => current() !== undefined }
}

export type ImagePreview = ReturnType<typeof createImagePreview>
