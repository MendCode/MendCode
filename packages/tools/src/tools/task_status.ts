import { z } from "zod"
import { defineTool } from "../tool"
import { binaryOutputNote, fail, truncateHeadTail } from "../util"
import { describeTask } from "./shell_output"

const DEFAULT_TAIL_CHARS = 2_000
const MAX_TAIL_CHARS = 20_000
/** Background shell task ids (`bg_…`, see background.ts); any other id names a workflow. */
const BACKGROUND_ID = /^bg_/

export default defineTool({
  name: "task_status",
  description:
    "State of background shell tasks and workflows (`id`; none: all). Sub-agents: `action` with `task_id`; progress only when the user asks how far one is. Do not poll.",
  permission: "read",
  args: z.object({
    task_id: z.string().optional(),
    action: z.enum(["list", "get", "wait", "cancel", "progress"]).optional(),
    timeout_ms: z.number().int().min(1).max(300_000).optional(),
    id: z.string().min(1).max(200).optional(),
    tailChars: z.number().int().min(0).max(MAX_TAIL_CHARS).optional(),
  }),
  async execute({ id, tailChars, task_id, action, timeout_ms }, context) {
    if (task_id || action) {
      if (action === "progress" && !context.taskStatus) return fail({ title: "task_status", message: "sub-agent progress is not available here" })
      if (!context.taskStatus) return fail({ title: "task_status", message: "child tasks are not available here" })
      if (action && action !== "list" && action !== "progress" && !task_id) return fail({ title: "task_status", message: "task_id required for get, wait and cancel" })
      try { return { output: await context.taskStatus({ task_id, action, timeout_ms }), title: "child task", truncated: false, isError: false } }
      catch (error) { return fail({ title: "task_status", message: String(error) }) }
    }
    if (id && !BACKGROUND_ID.test(id)) {
      if (!context.workflows) return fail({ title: `task_status ${id}`, message: "workflows are not available here" })
      return { output: await context.workflows.status(id), truncated: false, title: `workflow ${id}`, isError: false }
    }
    if (id) {
      if (!context.background) return fail({ title: "task_status", message: "background tasks are not available here" })
      const peek = context.background.peek(id, tailChars ?? DEFAULT_TAIL_CHARS)
      if (!peek) return fail({ title: `task_status ${id}`, message: `unknown task ${id}` })
      const binary = binaryOutputNote({ text: peek.tail })
      const capped = binary ? { text: binary, truncated: false } : truncateHeadTail({ text: peek.tail, ...(context.outputLimits ? { limits: { maxBytes: 8 * 1024 * 1024, maxLines: 100000 } } : {}) })
      const lines = [`${describeTask(peek.task)} · ${peek.task.command}`, `${peek.unread} characters of output not read yet`, capped.text ? `--- end of output ---\n${capped.text}` : "(no output yet)"]
      return {
        output: lines.join("\n"),
        truncated: capped.truncated,
        title: `${peek.task.id} · ${peek.task.status}`,
        isError: false,
        meta: { taskId: peek.task.id, status: peek.task.status, unread: peek.unread, ...(peek.task.exitCode !== undefined ? { exitCode: peek.task.exitCode } : {}) },
      }
    }
    const tasks = context.background?.list() ?? []
    const sections = [`Background tasks:\n${tasks.length ? tasks.map((task) => `${describeTask(task)} · ${task.command}`).join("\n") : "none"}`]
    if (context.taskStatus) sections.push(`Child tasks:\n${await context.taskStatus({ action: "list" })}`)
    if (context.workflows) sections.push(`Workflows:\n${await context.workflows.status()}`)
    return { output: sections.join("\n\n"), truncated: false, title: "task status", isError: false, meta: { background: tasks.length, running: tasks.filter((task) => task.status === "running").length } }
  },
})
