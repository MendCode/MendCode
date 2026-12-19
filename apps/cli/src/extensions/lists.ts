import type { PageLayout, ExtensionSettingRow, HelpSectionRows, PaletteEntry, PageSection, SlotContext, TuiActions } from "@mendcode/extension-api"
import type { Line } from "../ui/theme"
import { clean, themeLines } from "./sanitize"

/**
 * The extensible built-in lists (docs/extension-platform.md): palette entries, help sections, settings rows for /customize and sections
 * added to a page. Each is a few arrays that stay empty, and are never read, until an extension registers into them. A callback that
 * throws is reported on its owner's account (`guard`) and the list is drawn without it.
 */

type Guard = <T>(entry: { owner: string; disabled?: boolean }, what: string, work: () => T) => T | undefined

export type ProvidedEntry = { id: string; title: string; description: string; keywords: string }
/** `value` is what the row shows (cut for the screen); `text`, on a text row, is the whole value an edit starts from. */
export type SettingRowView = { id: string; owner: string; label: string; section: string; kind: "toggle" | "choice" | "text"; choices: readonly string[]; value: string; maxLength: number; text?: string }
export type HelpSectionView = { title: string; rows: ReadonlyArray<readonly [string, string]> }

const MAX_PROVIDED = 100
const MAX_HELP_ROWS = 60
const MAX_SECTION_ROWS = 60
const MAX_CHOICES = 12
const maxOf = (row: ExtensionSettingRow) => (Number.isInteger(row.maxLength) ? Math.min(200, Math.max(1, row.maxLength!)) : 80)
const ID = /^[\w.:-]{1,60}$/
const text = (value: unknown, max = 120) => clean(value).trim().slice(0, max)

export function createLists(options: { guard: Guard; fail(message: string): never; changed(): void }) {
  const providers: Array<{ owner: string; provide: () => readonly PaletteEntry[]; disabled: boolean }> = []
  /** What the providers answered when the palette last opened: the palette reads this, not the providers, on every key. */
  let provided: Array<ProvidedEntry & { owner: string; run: (actions: TuiActions) => void; disabled: boolean }> = []
  const helps: Array<{ owner: string; title: string; rows: HelpSectionRows; disabled: boolean }> = []
  const settingRows: Array<{ owner: string; row: ExtensionSettingRow; disabled: boolean }> = []
  const pageSections: Array<{ owner: string; page: string; section: PageSection; disabled: boolean }> = []
  const layouts: Array<{ owner: string; page: string; hide: readonly string[]; order: readonly string[] }> = []

  function layoutOf(page: string): { hide: readonly string[]; order: readonly string[] } {
    const mine = layouts.filter((entry) => entry.page === page)
    return { hide: mine.flatMap((entry) => entry.hide), order: [...new Set(mine.flatMap((entry) => entry.order))] }
  }

  return {
    register: {
      palette(owner: string, provide: unknown) {
        if (typeof provide !== "function") options.fail("palette.provider needs a function")
        providers.push({ owner, provide: provide as () => readonly PaletteEntry[], disabled: false })
        options.changed()
      },
      help(owner: string, section: { title?: unknown; rows?: unknown }) {
        const title = text(section?.title, 40)
        if (!title || (typeof section.rows !== "function" && !Array.isArray(section.rows))) options.fail("help.section needs a title and rows (a list of [key, what] or a function)")
        helps.push({ owner, title, rows: section.rows as HelpSectionRows, disabled: false })
        options.changed()
      },
      setting(owner: string, row: ExtensionSettingRow) {
        if (typeof row?.id !== "string" || !ID.test(row.id)) options.fail(`settings row id "${String(row?.id)}" is not valid`)
        if (!text(row.label, 40) || (row.kind !== "toggle" && row.kind !== "choice" && row.kind !== "text") || typeof row.get !== "function" || typeof row.set !== "function") options.fail("a settings row needs id, label, kind (toggle | choice | text), get and set")
        if (row.kind === "choice" && (!Array.isArray(row.choices) || row.choices.length < 2 || row.choices.length > MAX_CHOICES || row.choices.some((choice) => typeof choice !== "string" || !text(choice, 30)))) options.fail(`a choice row needs 2 to ${MAX_CHOICES} choices`)
        for (let i = settingRows.length - 1; i >= 0; i--) if (settingRows[i]!.row.id === row.id) settingRows.splice(i, 1)
        settingRows.push({ owner, row, disabled: false })
        options.changed()
      },
      layout(owner: string, page: unknown, layout: PageLayout) {
        if (typeof page !== "string" || !ID.test(page)) options.fail(`pageLayout page "${String(page)}" is not valid`)
        const ids = (value: unknown) => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string" && ID.test(id)).slice(0, 40) : [])
        layouts.push({ owner, page, hide: ids(layout?.hide), order: ids(layout?.order) })
        options.changed()
      },
      pageSection(owner: string, page: unknown, section: PageSection) {
        if (typeof page !== "string" || !ID.test(page)) options.fail(`pageSection page "${String(page)}" is not valid`)
        if (typeof section?.id !== "string" || !ID.test(section.id) || !text(section.title, 40) || typeof section.render !== "function") options.fail("a page section needs id, title and render")
        pageSections.push({ owner, page, section, disabled: false })
        options.changed()
      },
    },

    removeOwner(owner: string) {
      for (const list of [providers, helps, settingRows, pageSections, layouts] as Array<Array<{ owner: string }>>) for (let i = list.length - 1; i >= 0; i--) if (list[i]!.owner === owner) list.splice(i, 1)
      provided = provided.filter((entry) => entry.owner !== owner)
    },
    clear() {
      for (const list of [providers, helps, settingRows, pageSections, layouts] as unknown[][]) list.length = 0
      provided = []
    },
    get size() {
      return providers.length + helps.length + settingRows.length + pageSections.length + layouts.length
    },
    names(owner: string) {
      return [
        ...providers.filter((entry) => entry.owner === owner).map(() => "palette provider"),
        ...helps.filter((entry) => entry.owner === owner).map((entry) => `help:${entry.title}`),
        ...settingRows.filter((entry) => entry.owner === owner).map((entry) => `setting:${entry.row.id}`),
        ...pageSections.filter((entry) => entry.owner === owner).map((entry) => `section:${entry.page}/${entry.section.id}`),
        ...layouts.filter((entry) => entry.owner === owner).map((entry) => `layout:${entry.page}`),
      ]
    },

    /** Asks every provider for its entries (the palette just opened) and keeps the answers. Ids are made unique per owner. */
    refreshPalette() {
      if (providers.length === 0) {
        provided = []
        return
      }
      const next: typeof provided = []
      for (const entry of providers) {
        if (entry.disabled) continue
        const answer = options.guard(entry, "palette provider", () => entry.provide())
        if (!Array.isArray(answer)) continue
        for (const item of answer.slice(0, MAX_PROVIDED)) {
          if (next.length >= MAX_PROVIDED) break
          if (typeof item?.id !== "string" || !ID.test(item.id) || typeof item.run !== "function") continue
          const title = text(item.title)
          if (!title) continue
          next.push({ id: `provider:${entry.owner}:${item.id}`, owner: entry.owner, title, description: text(item.hint), keywords: text(item.keywords, 200), run: item.run, disabled: false })
        }
      }
      provided = next
    },
    provided: (): readonly ProvidedEntry[] => provided.map(({ id, title, description, keywords }) => ({ id, title, description, keywords })),
    hasProvided: (id: string) => provided.some((entry) => entry.id === id),
    runProvided(id: string, actions: TuiActions): boolean {
      const entry = provided.find((candidate) => candidate.id === id)
      if (!entry) return false
      options.guard(entry, `palette entry ${id}`, () => entry.run(actions))
      return true
    },

    /** The extensions' help sections as rows for the Extensions pane: a heading, then `[key, what]` rows. */
    helpSections(): HelpSectionView[] {
      return helps.flatMap((entry) => {
        const rows = options.guard(entry, `help section ${entry.title}`, () => (typeof entry.rows === "function" ? entry.rows() : entry.rows))
        if (!Array.isArray(rows)) return []
        const clean = rows.slice(0, MAX_HELP_ROWS).flatMap((row): Array<readonly [string, string]> => (Array.isArray(row) && row.length === 2 ? [[text(row[0], 40), text(row[1], 120)]] : []))
        return clean.length ? [{ title: entry.title, rows: clean }] : []
      })
    },

    /** The settings rows extensions added, with the value each reports now (a row that throws shows `?`). */
    settingRows(): SettingRowView[] {
      return settingRows.filter((entry) => !entry.disabled).map(({ owner, row }) => {
        const value = options.guard({ owner }, `settings row ${row.id}`, () => row.get())
        const shown = row.kind === "toggle" ? (value === true ? "on" : "off") : typeof value === "string" ? text(value, row.kind === "text" ? 60 : 30) : "?"
        const whole = row.kind === "text" && typeof value === "string" ? { text: clean(value).slice(0, maxOf(row)) } : {}
        return { id: row.id, owner, label: text(row.label, 40), section: text(row.section ?? owner, 30), kind: row.kind, choices: row.kind === "choice" ? row.choices!.map((choice) => text(choice, 30)) : ["off", "on"], value: shown, maxLength: maxOf(row), ...whole }
      })
    },
    /** Hands a typed line to a text row's `set` (cut to the row's `maxLength`). */
    setText(id: string, value: string): boolean {
      const entry = settingRows.find((candidate) => candidate.row.id === id && !candidate.disabled && candidate.row.kind === "text")
      if (!entry) return false
      options.guard(entry, `settings row ${id}`, () => entry.row.set(clean(value).slice(0, maxOf(entry.row))))
      return true
    },
    /** Turns a toggle over or moves a choice to its next value, through the owner's `set`. */
    stepSetting(id: string): boolean {
      const entry = settingRows.find((candidate) => candidate.row.id === id && !candidate.disabled)
      if (!entry) return false
      const { row, owner } = entry
      options.guard({ owner }, `settings row ${id}`, () => {
        if (row.kind === "text") return
        if (row.kind === "toggle") row.set(row.get() !== true)
        else {
          const choices = row.choices!
          row.set(choices[(choices.indexOf(String(row.get())) + 1) % choices.length]!)
        }
      })
      return true
    },

    /** The sections extensions added to `page`: a titled block each, to follow the page's own rows. */
    sectionRows(page: string, ctx: SlotContext): Line[] {
      const out: Line[] = []
      const layout = layoutOf(page)
      const placed = (id: string) => { const at = layout.order.indexOf(id); return at < 0 ? layout.order.length : at }
      const added = pageSections.filter((entry) => entry.page === page && !entry.disabled && !layout.hide.includes(entry.section.id))
      for (const entry of added.map((item, index) => ({ item, index })).sort((a, b) => placed(a.item.section.id) - placed(b.item.section.id) || a.index - b.index).map(({ item }) => item)) {
        const rows = options.guard(entry, `page section ${entry.section.id}`, () => themeLines(entry.section.render(Object.freeze({ ...ctx })), MAX_SECTION_ROWS))
        if (!rows?.length) continue
        out.push([], [{ text: text(entry.section.title, 40), fg: "primary", bold: true }], ...rows)
      }
      return out
    },
    /** What the layouts registered for `page` hide and order (every extension's, in registration order). */
    layoutOf,
    hasLayout: (page: string) => layouts.some((entry) => entry.page === page),
    hasPageSections: (page: string) => pageSections.some((entry) => entry.page === page && !entry.disabled),
  }
}

export type ExtensionLists = ReturnType<typeof createLists>
