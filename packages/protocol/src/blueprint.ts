import { z } from "zod"
import { lazySchema } from "./lazy"

/** An idea thought through in a chat (docs/blueprints.md): `.mendcode/specs/<name>/idea.md` of the project. */
export const BlueprintDocument = lazySchema(() => z.object({
  title: z.string(),
  idea: z.string(),
  decided: z.array(z.string()),
  open: z.array(z.string()),
  dropped: z.array(z.object({ what: z.string(), why: z.string() })),
}))
export type BlueprintDocument = z.infer<typeof BlueprintDocument>

/** What the `blueprint` tool takes: the document with its limits. */
export const BlueprintToolArgs = lazySchema(() => {
  const item = z.string().trim().min(1).max(400)
  return z.strictObject({
    title: z.string().trim().min(1).max(100).describe("A short name for the idea"),
    idea: z.string().trim().min(1).max(1_500).describe("What it is and who it is for, in one short paragraph"),
    decided: z.array(item).max(40).describe("What the user settled, one short line each"),
    open: z.array(item).max(40).describe("Questions still to answer, one each; empty when nothing is missing"),
    dropped: z.array(z.strictObject({ what: item, why: item })).max(40).describe("What was ruled out, and why"),
  })
})

/** `draft`: still being thought through; `planned`, `building`: what its last button asked for. */
export type BlueprintStatus = "draft" | "planned" | "building"
/** `path` is relative to the project; `sessionId` the chat that wrote it last. */
export type Blueprint = BlueprintDocument & { path: string; status: BlueprintStatus; updatedAt: number; sessionId?: string }
/** What `blueprint.list` answers: `draft` is there while the session has one open, with its document once it was written. `more`: some did not fit. */
export type BlueprintList = { enabled: boolean; blueprints?: Blueprint[]; draft?: { blueprint?: Blueprint }; more?: boolean }
