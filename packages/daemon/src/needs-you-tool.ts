import type { SessionId } from "@mendcode/protocol"
import type { Store } from "@mendcode/store"
import { defineTool, fail } from "@mendcode/tools"
import { z } from "zod"

export function createNeedsYouTool(input: {
  store: Pick<Store, "meta" | "sessionInfo" | "hasSession">
  mask(id: SessionId, text: string): string
  now(): number
  changed(id: SessionId): void
}) {
  return defineTool({
    name: "needs_you",
    permission: "write",
    description: "Leave one short non-sensitive sentence in the user's attention inbox without stopping work. Optional link: HTTP(S) without credentials or query, or a project-relative path. Never use for approvals, questions requiring an answer or routine completion.",
    args: z.strictObject({ text: z.string().min(1).max(240), link: z.string().min(1).max(512).optional() }),
    async execute(args, context) {
      const title = "Needs you"
      const { inbox } = await import("./needs-you")
      let owner = context.sessionId as SessionId | undefined
      for (let depth = 0; owner && depth < 32; depth++) {
        const session = input.store.sessionInfo(owner)
        if (!session) break
        if (input.store.meta.get(`session.local-tools.restricted:${owner}`) === "true") return fail({ title, message: "The attention inbox is local only." })
        if (input.mask(owner, args.text) !== args.text || (args.link && input.mask(owner, args.link) !== args.link)) return fail({ title, message: "Do not include secrets in a notice." })
        if (session.parentId) { owner = session.parentId as SessionId; continue }
        const error = inbox(input.store.meta, input.changed, (id) => input.store.hasSession(id)).add(owner, args.text, args.link, input.now())
        if (error) return fail({ title, message: error })
        return { title, output: "Notice pending in the owning chat.", truncated: false, isError: false }
      }
      return fail({ title, message: "No owning chat available." })
    },
  })
}
