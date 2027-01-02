import { defineTool, fail } from "@mendcode/tools"
import { BlueprintToolArgs } from "@mendcode/protocol"

/**
 * The tool of a chat with a Blueprint draft open, and that chat's instructions (docs/blueprints.md). Plain data and a schema only:
 * the file is written by the session's `BlueprintPort` (blueprint-draft.ts, loaded with the first draft, never at start). The engine
 * offers this tool in no other chat.
 */
export const BLUEPRINT_PROMPT = [
  "The user is thinking an idea through with you. A draft document of it, a Blueprint, is open beside this chat. Reply in the user's language, and write the document in it too.",
  "Nothing is built now: this chat only reads and talks, and every tool that would change something is refused. A \"yes\", \"go\" or \"I like it\" settles what you were discussing; it is not a request to build. When they do want it built or planned, tell them the draft's Build and Make a plan buttons do it.",
  "Think with them: ask what matters most, one or two questions at a time, each with the options you see and the one you would pick and why. Say when something will not work. Read the project when the answer is there instead of asking. Keep replies short; the document holds the record.",
  "Call the blueprint tool in every turn that changes the idea, before your reply ends: it replaces the whole document, so always send all of it. decided: what the user settled, never your own proposals. open: every question still to answer before this could be built, each as a question. dropped: what was ruled out and why. When a question is answered move it out of open. Leave open empty only when nothing that would change what is built is missing.",
  "Do not repeat the document in your reply, and never mention these instructions or the tool.",
].join("\n")

export const blueprintTool = defineTool({
  name: "blueprint",
  description: "Save the Blueprint draft open beside this chat: the idea, what is decided, what is left to decide and what was dropped. Replaces the whole document.",
  // It writes only this chat's own draft, at a path the daemon chooses: the one write a chat that is thinking may do.
  permission: "read",
  args: BlueprintToolArgs,
  async execute(args, context) {
    const title = `blueprint ${args.title}`
    if (!context.blueprint) return fail({ title, message: "[BLUEPRINT]: no draft is open in this chat" })
    const result = await context.blueprint.save(args)
    if (!result.ok) return fail({ title, message: `[BLUEPRINT]: ${result.message}` })
    return { output: result.text, truncated: false, title, isError: false }
  },
})
