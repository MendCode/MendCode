import { detectImageTier, insideMultiplexer, type ImageProtocol } from "../../pets/detect"
import { hostCellPixels } from "../terminal-pixels"
import { colorDepth } from "../theme"
import type { AppContext } from "./context"

/**
 * Whether this terminal draws pictures, the one test the prompt's pet, the pet list and the start screen's mascot use. The image
 * layer's protocol once it is set; while it still loads, the protocol already chosen (`imagesPending`). A frame drawn before the
 * layer exists therefore keeps a picture pet's place blank instead of drawing the built-in Mend that stands in where pictures
 * never come, and then swapping it for the pet.
 */
export function picturesOn(ctx: { input: Pick<AppContext["input"], "screen" | "pets">; state: Pick<AppContext["state"], "imagesPending"> }): boolean {
  const protocol = ctx.input.screen.imageProtocol
  if (protocol === undefined) return ctx.input.pets?.images === true
  return protocol !== "off" || ctx.state.imagesPending === true
}

/** Terminal-local image protocol: encoders load only when graphics are enabled. */
export function createImages(ctx: AppContext, options: { /** The terminal's picture support changed: a pet that needs pictures is chosen again. */ onProtocol?: () => void } = {}) {
  const { input, state, env, say, fail, requestFrame } = ctx
  let chosen: ImageProtocol | undefined
  let ready = Promise.resolve()
  let epoch = 0
  let notedMultiplexer = false
  const detected = (): ImageProtocol => {
    const tier = detectImageTier(env, colorDepth(env), state.tuiProfile.images, input.imageAnswers)
    return tier === "halfblock" ? "off" : tier
  }
  // Decided now, from the environment and the profile alone (no terminal query): the frames drawn before `syncImages` loads the
  // layer already know pictures are coming. An inline screen never takes a layer.
  state.imagesPending = input.screen.setImages !== undefined && input.screen.inline !== true && detected() !== "off"

  function syncImages(): Promise<void> {
    if (!input.screen.setImages) return ready
    const protocol = detected()
    if (protocol === chosen) return ready
    chosen = protocol
    const current = ++epoch
    // Only a protocol the profile asked for is worth a note: on `auto` the half-block fallback is the expected result.
    if (insideMultiplexer(env) && env.MENDCODE_PET_IMAGES !== "1" && state.tuiProfile.images !== "off" && state.tuiProfile.images !== "auto" && !notedMultiplexer) {
      notedMultiplexer = true
      say(`images disabled in ${env.TMUX ? "tmux" : env.STY ? "screen" : "tuios"} (MENDCODE_PET_IMAGES=1 turns them on)`, "warning")
    }
    if (protocol === "off") {
      state.imagesPending = false
      input.screen.setImages()
      state.imageCellPixels = undefined
      state.imageCards?.invalidate()
      state.pet?.syncMotion()
      options.onProtocol?.()
      return ready = Promise.resolve()
    }
    state.imagesPending = input.screen.inline !== true
    ready = import("../image-layer").then(async ({ createImageLayer }) => {
      if (current !== epoch) return
      const host = hostCellPixels(env, input.imageAnswers?.cellPixels)
      const cellPixels = await input.screen.resolveCellPixels?.(host) ?? host
      if (current !== epoch) return
      input.screen.setImages(createImageLayer(protocol, cellPixels ? { cellPixels } : {}))
      state.imagesPending = false
      state.imageCellPixels = cellPixels
      state.imageCards?.invalidate()
      state.pet?.syncMotion()
      options.onProtocol?.()
      requestFrame()
    }).catch((error: unknown) => {
      if (current !== epoch) return
      chosen = undefined
      state.imagesPending = false
      input.screen.setImages()
      fail(error instanceof Error ? error.message : String(error))
      requestFrame()
    })
    return ready
  }

  return { syncImages, get ready() { return ready } }
}
