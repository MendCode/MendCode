import { createWorkflowsPageState, parseWorkflowCommand, preload } from "../lazy-pages"
import { inProject } from "../../view/project-scope"
import { SLASH_COMMANDS } from "../../view/commands"
import type { SessionId, WorkflowId, WorkflowSummary } from "@mendcode/protocol"
import type { WorkflowControlAction } from "../../view/workflows-page"
import type { AppContext } from "./context"

export function createWorkflows(ctx: AppContext) {
  const { input, state, requestFrame, report, say, fail } = ctx
  let lastHubNote: string | undefined

  /**
   * Asks the daemon for the runs of the page's scope. The page never waits on it: while the page has no list yet it draws the
   * last one it got for this scope (or the runs of this project it already follows), and the reply replaces it.
   */
  /** The saved workflows (user, packages, project) for the Saved tab; the runs of the other tabs stay as they are. */
  async function loadSaved() {
    const reply = await input.send({ type: "workflow.saved", directory: input.directory ?? "" })
    if (reply.ok) state.workflowSaved = (reply.result?.saved ?? []) as typeof state.workflowSaved
    else fail(reply.error.message)
    requestFrame()
  }

  async function loadWorkflows() {
    const scope = state.workflowsState.scope
    if (scope === "saved") {
      state.workflowsLoaded = true
      state.workflowsError = ""
      return loadSaved()
    }
    if (!state.workflowsLoaded) {
      const known = state.workflows.filter((run) => scope === "all" || inProject(run.directory, input.directory))
      const seed = state.workflowsSeen[scope] ?? (known.length ? known : undefined)
      if (seed) {
        state.workflows = seed
        state.workflowsLoaded = true
        state.workflowsError = ""
      }
      requestFrame()
    }
    const reply = await input.send({ type: "workflow.list", hubs: true, ...(scope === "project" ? { directory: input.directory ?? "" } : {}) })
    if (reply.ok) {
      const runs = (reply.result?.workflows ?? []) as WorkflowSummary[]
      state.workflowsSeen[scope] = runs
      if (state.workflowsState.scope !== scope) return
      state.workflows = runs
      const omitted = Number(reply.result?.omitted ?? 0)
      if (omitted > 0) say(`${omitted} older workflow${omitted === 1 ? " is" : "s are"} not listed; the newest are shown`, "info")
      // The hub's runs could not be listed (its link, its token, its build): said once per reason, not at every refresh.
      const hubNote = ((reply.result?.hubs ?? []) as Array<{ note: string }>)[0]?.note
      if (hubNote && hubNote !== lastHubNote) say(hubNote, "info")
      lastHubNote = hubNote
      state.workflowsLoaded = true
      state.workflowsError = ""
    } else if (state.workflowsState.scope === scope) {
      if (state.workflowsLoaded) fail(reply.error.message)
      else state.workflowsError = reply.error.message
    }
    requestFrame()
  }

  async function openWorkflows() {
    state.page = "workflows"
    state.workflowsState = createWorkflowsPageState("all")
    state.workflowsLoaded = false
    state.workflowsError = ""
    requestFrame()
    void loadSaved()
    await loadWorkflows()
  }

  /**
   * A workflow's run picked in the sessions list: /workflows on that run, its tasks and their state, as a workflow reads in
   * Claude Code, instead of the empty chat that only holds its tasks. False when the session is no run's root (a task opens as a chat).
   */
  async function openWorkflowOf(sessionId: SessionId): Promise<boolean> {
    const reply = await input.send({ type: "workflow.list", hubs: true })
    if (!reply.ok) return false
    const runs = (reply.result?.workflows ?? []) as WorkflowSummary[]
    const at = runs.findIndex((run) => run.rootSessionId === sessionId)
    if (at < 0) return false
    await preload("workflows")
    state.workflows = runs
    state.workflowsSeen.all = runs
    state.workflowsState = createWorkflowsPageState("all", runs[at]!.workflowId)
    state.workflowsLoaded = true
    state.workflowsError = ""
    state.page = "workflows"
    requestFrame()
    return true
  }

  async function controlWorkflow(workflowId: string, action: WorkflowControlAction | "retry" | "approve" | "reject", taskId?: string) {
    const reply = await input.send({ type: "workflow.control", workflowId: workflowId as WorkflowId, action, ...(taskId ? { taskId } : {}) })
    report(reply)
    if (reply.ok && action === "delete") {
      state.workflows = state.workflows.filter((run) => run.workflowId !== workflowId)
      for (const scope of ["project", "all"] as const) if (state.workflowsSeen[scope]) state.workflowsSeen[scope] = state.workflowsSeen[scope]!.filter((run) => run.workflowId !== workflowId)
    }
    requestFrame()
  }

  /** `/workflows <name|file>`: previews what will run (every check command, the applied permission); `--yes` starts it. */
  async function workflowCommand(args: string, forced?: ReturnType<typeof parseWorkflowCommand>) {
    const parsed = forced ?? parseWorkflowCommand(args)
    if (!parsed.ok) {
      state.notice = parsed.error
      return
    }
    const { spec } = parsed
    if (spec.kind === "accept") {
      const reply = await input.send({ type: "workflow.control", workflowId: spec.workflowId as WorkflowId, action: "accept", reason: spec.reason })
      if (reply.ok) say("workflow accepted as completed", "success")
      else fail(reply.error.message)
      return
    }
    if (spec.kind === "resume") {
      const reply = await input.send({ type: "workflow.control", workflowId: spec.workflowId as WorkflowId, action: "resume" })
      if (reply.ok) say("workflow resumed", "success")
      else fail(reply.error.message)
      return
    }
    if (spec.kind === "budget") {
      const reply = await input.send({ type: "workflow.script", workflowId: spec.workflowId as WorkflowId, action: "budget", budget: spec.budget })
      if (reply.ok) say(`caps raised: ${Object.entries(spec.budget).map(([key, value]) => `${key} ${value}`).join(", ")} — /workflows resume ${spec.workflowId}`, "success")
      else fail(reply.error.message)
      return
    }
    if (spec.kind === "save") {
      if (input.remote) return say("saving writes a file on the machine that runs the daemon; this terminal is connected to a remote one", "warning")
      if (SLASH_COMMANDS.some((entry) => entry.name === spec.name || entry.aliases.includes(spec.name))) return fail(`/${spec.name} is a built-in command; choose another name`)
      const reply = await input.send({ type: "workflow.script", workflowId: spec.workflowId as WorkflowId, action: "save", name: spec.name })
      if (reply.ok) say(`saved as ${spec.name}: run it with /${spec.name}${state.workflows.find((run) => run.workflowId === spec.workflowId)?.script ? " key=value ..." : ""}`, "success")
      else fail(reply.error.message)
      return
    }
    if (spec.kind === "saved") {
      const reply = await input.send({ type: "workflow.saved", directory: input.directory ?? "" })
      if (!reply.ok) return fail(reply.error.message)
      const saved = (reply.result?.saved ?? []) as Array<{ name: string; source: string; pkg?: string }>
      state.notice = saved.length ? `saved workflows: ${saved.map((entry) => `/${entry.name}${entry.pkg ? ` (${entry.pkg})` : ""}`).join(" ")}` : "no saved workflows yet: s on a run in /workflows saves it"
      return
    }
    if (spec.kind === "update" || spec.kind === "new" || spec.kind === "convert") {
      if (input.remote) return say("script files are local; this terminal is connected to a remote daemon", "warning")
      const message = await scriptFileCommand(spec)
      if (message) state.notice = message
      return
    }
    let plan: unknown
    let scriptName: string | undefined
    if (spec.kind === "run") {
      if (input.remote) return say("script workflows start only on the machine that runs them", "warning")
      if ("file" in spec.source) {
        const file = spec.source.file.startsWith("/") ? spec.source.file : `${input.directory ?? "."}/${spec.source.file}`
        const script = await Bun.file(file).text().catch(() => undefined)
        if (script === undefined) return fail(`cannot read ${spec.source.file}`)
        plan = { script, origin: "file", ...(spec.args ? { args: spec.args } : {}) }
      } else plan = { scriptRef: spec.source.ref, ...(spec.args ? { args: spec.args } : {}) }
      scriptName = "file" in spec.source ? spec.source.file : spec.source.ref
    } else if ("file" in spec.source) {
      if (input.remote) return say("workflow files disabled while remote; use a workflow name", "warning")
      const file = spec.source.file.startsWith("/") ? spec.source.file : `${input.directory ?? "."}/${spec.source.file}`
      plan = await Bun.file(file).json().catch(() => undefined)
      if (plan === undefined) return fail(`cannot read ${spec.source.file} as JSON`)
    } else plan = { ref: spec.source.ref }
    const directory = input.directory ?? ""
    const preview = await input.send({ type: "workflow.preview", directory, plan: plan as never, ...(spec.permission ? { permission: spec.permission } : {}), ...(state.sessionId ? { originSessionId: state.sessionId } : {}) })
    if (!preview.ok) return fail(preview.error.message)
    const problems = (preview.result?.problems ?? []) as string[]
    if (problems.length) return fail(problems.slice(0, 3).join(" · "))
    const summary = preview.result?.summary as { estimate?: { line: string; notice: string }; name: string; tasks: Array<{ kind?: string; map?: { maxItems: number } }>; checks: string[]; permission: string; phases?: unknown[]; overlapPolicy?: string; maxConcurrent?: number; script?: { hash: string; origin: string; meta: { phases?: unknown[]; budget?: Record<string, number> } } } | undefined
    if (!spec.confirmed && summary?.script) {
      // What a script may spend and what it is, before it runs: the user's approval is the `--yes` that follows this line.
      const caps = Object.entries(summary.script.meta.budget ?? {}).map(([key, value]) => `${key} ${value}`).join(", ") || "no caps declared (10 agent calls)"
      state.notice = `${summary.name}: script ${scriptName ?? ""} · ${summary.script.origin} · sha256 ${summary.script.hash.slice(0, 12)} · caps ${caps} · up to ${summary.maxConcurrent ?? 16} agents at once · ${summary.permission}${summary.checks.length ? ` · checks: ${summary.checks.join(", ")}` : ""}${summary.estimate ? ` · expected ${summary.estimate.line}` : ""} — add --yes to start`
      return
    }
    if (!spec.confirmed) {
      const checks = summary?.checks.length ? ` · checks: ${summary.checks.join(", ")}` : " · no checks"
      const composed = [summary?.overlapPolicy ? `overlap ${summary.overlapPolicy}` : undefined, summary?.phases?.length ? `${summary.phases.length} phases` : undefined, ...summary?.tasks.filter((task) => task.kind === "map").map((task) => `map ≤${task.map?.maxItems ?? 0}`) ?? []].filter(Boolean)
      state.notice = `${summary?.name ?? "workflow"}: ${summary?.tasks.length ?? 0} tasks${composed.length ? ` · ${composed.join(" · ")}` : ""} · ${summary?.permission ?? "ask"}${checks} — add --yes to start`
      return
    }
    const reply = await input.send({ type: "workflow.start", directory, plan: plan as never, ...(spec.permission ? { permission: spec.permission } : {}), ...(state.sessionId ? { originSessionId: state.sessionId } : {}) })
    if (!reply.ok) return fail(reply.error.message)
    const workflow = reply.result?.workflow as WorkflowSummary | undefined
    // What it is expected to use, inline: the run is already going, this is for the user to know, not to answer.
    const estimate = (reply.result?.estimate ?? summary?.estimate) as { line: string; notice: string } | undefined
    say(`workflow ${workflow?.name ?? ""} · ${workflow?.state ?? "running"}${estimate ? ` · expected ${estimate.line}` : ""}${estimate?.notice ? ` · ${estimate.notice}` : ""}`, estimate?.notice ? "warning" : "success")
    await openWorkflows()
  }

  /** `/<name> args` of a saved workflow: the user typed it, so it starts at once (its estimate and caps show inline); a model never starts it. */
  async function runSavedWorkflow(command: { name: string; args: string; kind: "script" | "plan" }) {
    // Typed in a fresh terminal, the command parser and the workflows page are not loaded yet.
    await preload("workflows")
    // A saved plan is started by its name, never parsed as text: a plan called `run` or `saved` is not a /workflows subcommand.
    if (command.kind === "plan") return workflowCommand("", { ok: true, spec: { kind: "start", source: { ref: command.name }, confirmed: true } })
    await workflowCommand(`run ${command.name}${command.args ? ` ${command.args}` : ""} --yes`)
  }

  /** `/workflows new|convert|update`: script files on this machine. Returns the line to show. */
  async function scriptFileCommand(spec: Extract<ReturnType<typeof parseWorkflowCommand> & { ok: true }, { ok: true }>["spec"]): Promise<string | undefined> {
    const base = input.directory ?? "."
    const resolve = (file: string) => (file.startsWith("/") ? file : `${base}/${file}`)
    if (spec.kind === "new") {
      if (!input.dataDir) return "no data directory: write the script yourself and run it with /workflows run <file.js>"
      const { workflowStarter } = await import("../../view/workflow-script")
      const file = `${input.dataDir}/workflows/${spec.name}.js`
      if (await Bun.file(file).exists()) return `workflows/${spec.name}.js already exists`
      await Bun.write(file, workflowStarter(spec.name))
      return `wrote workflows/${spec.name}.js in your data folder — edit it, then /workflows run ${spec.name}`
    }
    if (spec.kind === "convert") {
      const plan = await Bun.file(resolve(spec.file)).json().catch(() => undefined)
      if (plan === undefined) return `cannot read ${spec.file} as JSON`
      const { planToScript } = await import("../../view/workflow-convert")
      const converted = planToScript(plan, spec.file)
      if (!converted.ok) return converted.problems.slice(0, 2).join(" · ")
      const out = resolve(spec.file.replace(/\.json$/, "") + ".js")
      if (await Bun.file(out).exists()) return `${out} already exists`
      await Bun.write(out, converted.script)
      return `wrote ${out}${converted.notes.length ? ` · ${converted.notes[0]}` : ""} — /workflows run ${spec.file.replace(/\.json$/, ".js")}`
    }
    if (spec.kind === "update") {
      const script = await Bun.file(resolve(spec.file)).text().catch(() => undefined)
      if (script === undefined) return `cannot read ${spec.file}`
      const reply = await input.send({ type: "workflow.script", workflowId: spec.workflowId as WorkflowId, action: "update", script })
      return reply.ok ? `script updated — /workflows resume ${spec.workflowId} re-runs only the changed calls` : reply.error.message
    }
    return undefined
  }

  /** Live workflows of this project: asked once at start, then kept by `workflow.changed`. */
  async function loadLiveWorkflows() {
    const reply = await input.send({ type: "workflow.list", ...(input.directory ? { directory: input.directory } : {}) })
    for (const run of ((reply.ok ? reply.result?.workflows : undefined) ?? []) as WorkflowSummary[]) noteWorkflow(run, false)
    requestFrame()
  }

  function noteWorkflow(run: WorkflowSummary, deleted: boolean) {
    if (!inProject(run.directory, input.directory)) return
    state.workflows = [...state.workflows.filter((existing) => existing.workflowId !== run.workflowId), ...(deleted ? [] : [run])]
    if (!deleted && !["completed", "failed", "stopped"].includes(run.state)) state.liveWorkflows.set(run.workflowId, run.state === "needs_input" || run.state === "blocked")
    else state.liveWorkflows.delete(run.workflowId)
  }

  return { loadWorkflows, loadSaved, openWorkflows, openWorkflowOf, controlWorkflow, workflowCommand, runSavedWorkflow, loadLiveWorkflows, noteWorkflow }
}
