import { PAGE_DATA_ITEMS, type PageData } from "@mendcode/extension-api/views"
import type { ChangesReport, ModelsReport, SessionSummary } from "@mendcode/protocol"
import type { Loop } from "@mendcode/protocol"
import type { WorkflowRun } from "@mendcode/protocol"
import { customizeSections, helpKeyRows } from "../ui/lazy-pages"
import { SLASH_COMMANDS, type SlashCommand } from "./commands"
import type { Bindings } from "../ui/keymap"

/**
 * The typed models of the `page` slot (`PageModel.data`): the facts a built-in page already holds, as plain data a view can draw its own
 * way. Built only when a `page` view exists; a list is cut to `PAGE_DATA_ITEMS`. The page's own state (selection, scroll, typing) is untouched.
 */

const cut = <T,>(items: readonly T[]) => ({ list: items.slice(0, PAGE_DATA_ITEMS), omitted: Math.max(0, items.length - PAGE_DATA_ITEMS) })

export function sessionsData(input: { sessions: readonly SessionSummary[]; currentId?: string; selectedId?: string; query: string }): PageData {
  const { list, omitted } = cut(input.sessions)
  return { kind: "sessions", omitted, query: input.query, items: list.map((session) => ({ id: session.sessionId, title: session.title, directory: session.directory, state: session.state, updatedAt: session.updatedAt, current: session.sessionId === input.currentId, selected: session.sessionId === input.selectedId })) }
}

export function loopsData(input: { loops: readonly Loop[]; selected: number; scope: string }): PageData {
  const { list, omitted } = cut(input.loops)
  return { kind: "loops", omitted, scope: input.scope, items: list.map((loop, index) => ({ id: loop.loopId, name: loop.name, state: loop.state, runs: loop.runs, ...(loop.nextWakeAt !== undefined ? { nextWakeAt: loop.nextWakeAt } : {}), selected: index === input.selected })) }
}

export function workflowsData(input: { runs: readonly Pick<WorkflowRun, "workflowId" | "name" | "state" | "startedAt" | "endedAt" | "objective">[]; saved: readonly { name: string }[]; scope: string }): PageData {
  const { list, omitted } = cut(input.runs)
  return { kind: "workflows", omitted, scope: input.scope, saved: input.saved.slice(0, PAGE_DATA_ITEMS).map((entry) => entry.name), runs: list.map((run) => ({ id: run.workflowId, name: run.name, state: run.state, startedAt: run.startedAt, ...(run.endedAt !== undefined ? { endedAt: run.endedAt } : {}), objective: run.objective.slice(0, 200) })) }
}

export function changesData(input: { report: ChangesReport; selected: number }): PageData {
  const { list, omitted } = cut(input.report.files)
  return { kind: "changes", root: input.report.root, ...(input.report.branch ? { branch: input.report.branch } : {}), omitted: omitted + input.report.omittedFiles, files: list.map((file, index) => ({ path: file.path, status: file.status, additions: file.additions, deletions: file.deletions, binary: file.binary, selected: index === input.selected })) }
}

export function modelPickerData(input: { report: ModelsReport; favorites: readonly string[]; current?: string }): PageData {
  const { list, omitted } = cut(input.report.models)
  return { kind: "model-picker", engine: input.report.engine, selectable: input.report.selectable, ...(input.current ? { current: input.current } : {}), omitted, models: list.map((model) => ({ id: model.id, ...(model.provider ? { provider: model.provider } : {}), favorite: input.favorites.includes(model.id) })) }
}

export function customizeData(input: { page: "customize" | "settings"; row?: string }): PageData {
  const { groups, labels } = customizeSections()
  return { kind: input.page, ...(input.row ? { row: input.row } : {}), groups: groups.map((group) => ({ title: group.title, parts: group.parts.map((part) => ({ title: part.title, rows: part.rows.map((row) => ({ id: row, label: labels[row] ?? row })) })) })) }
}

export function helpData(input: { bindings?: Bindings; builtin?: readonly SlashCommand[] }): PageData {
  return { kind: "help", sections: [
    { id: "keys", title: "Keys", rows: helpKeyRows(input.bindings).slice(0, PAGE_DATA_ITEMS) },
    { id: "commands", title: "Commands", rows: (input.builtin ?? SLASH_COMMANDS).slice(0, PAGE_DATA_ITEMS).map((command): readonly [string, string] => [`/${command.name}`, command.summary]) },
  ] }
}
