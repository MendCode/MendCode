import { defineTool, fail } from "@mendcode/tools"
import { z } from "zod"

export const packageMutation = (action: string) => !["list", "info", "search", "check"].includes(action)

export const packagesTool = defineTool({
  name: "profiles",
  tier: "balanced",
  description: "Manage MendCode profiles (also packages or plugins; a session's shell is refused these, this tool does them): list, info (contents, capabilities, precedence, overlays), search configured sources, install or update (replace) by name from a configured sourceId or a local folder path, enable, disable, switch-look, remove to Trash, new scaffold, check. Local only. Use exact key or name. Mutations need one approval card at any size; project ones need trust. Skill profiles coexist; switch-look replaces the scope's look. Enable and disable apply at once, no /reload.",
  permission: "write",
  args: z.strictObject({
    action: z.enum(["list", "info", "search", "install", "enable", "disable", "switch-look", "remove", "new", "check"]),
    name: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/).optional(),
    key: z.string().regex(/^(user|project):[a-z0-9][a-z0-9._-]{0,63}$/).optional(),
    sourceId: z.string().min(1).max(4096).optional(),
    scope: z.enum(["user", "project"]).optional(),
    query: z.string().max(500).optional(),
    replace: z.boolean().optional(),
  }),
  permissionFor: (input) => packageMutation(input.action) ? "write" : "read",
  approvalFor: (input) => packageMutation(input.action),
  async preview(input, context) {
    if (!context.packages) return "Profiles unavailable; no changes will run"
    try { return await context.packages.preview(input) } catch (error) { return `Refused: ${error instanceof Error ? error.message : "profile preview failed"}` }
  },
  async execute(input, context) {
    if (!context.packages) return fail({ title: "profiles", message: "Profiles unavailable or local only" })
    try {
      const result = await context.packages.run(input)
      return { title: `profiles ${input.action}`, output: JSON.stringify(result), truncated: false, isError: false }
    } catch (error) { return fail({ title: `profiles ${input.action}`, message: error instanceof Error ? error.message : "Profile operation failed" }) }
  },
})
