import type { SessionId, SessionSummary } from "@mendcode/protocol"

/**
 * The families of the left list (docs/sidebar.md "Families"): a chat another one started (from a chat, a bot or a sub-agent) has one
 * row, under the chat that started it. Worked out once per build of the list, from what the list already holds.
 */
export type FamilyMember = Pick<SessionSummary, "sessionId" | "updatedAt"> & Partial<Pick<SessionSummary, "parentId" | "launchedBy" | "createdAt" | "lastHumanAt" | "backAt">>
export type Families<S extends FamilyMember> = {
  /** The sessions that stand under another one, by id: they have no row of their own anywhere else. */
  attached: ReadonlySet<string>
  childrenOf(id: string): readonly S[]
  /** Every session under this one, at any depth. */
  under(id: string): S[]
}

/** The children a family shows before its `+ N more` row. */
export const FAMILY_PREVIEW = 3
/** A chain longer than this is no family anyone started: its sessions stay at the top level (a cycle would otherwise hide them all). */
const MAX_DEPTH = 32
const NONE: readonly never[] = []

/** The fold and page key of a family; a folder path or a bot's key never starts with it. */
const FAMILY = "family:"
export const familyKey = (id: string) => `${FAMILY}${id}`
export const familyOfKey = (key: string): string | undefined => key.startsWith(FAMILY) ? key.slice(FAMILY.length) : undefined

/** `parents`: whether a session can hold this child here: the list draws it (or draws the one it is under), and the child has no better place. */
export function familiesOf<S extends FamilyMember>(sessions: readonly S[], parents: (id: SessionId, child: S) => boolean): Families<S> {
  const above = new Map<string, string>()
  for (const session of sessions) {
    const parent = session.launchedBy ?? session.parentId
    if (parent !== undefined && parent !== session.sessionId && parents(parent, session)) above.set(session.sessionId, parent)
  }
  const rooted = (id: string) => {
    let at: string | undefined = id
    for (let step = 0; step < MAX_DEPTH; step++) if ((at = above.get(at)) === undefined) return true
    return false
  }
  const attached = new Set<string>()
  const children = new Map<string, S[]>()
  for (const session of sessions) {
    const parent = above.get(session.sessionId)
    if (parent === undefined || !rooted(session.sessionId)) continue
    attached.add(session.sessionId)
    const list = children.get(parent)
    if (list) list.push(session)
    else children.set(parent, [session])
  }
  for (const list of children.values()) if (list.length > 1) list.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || a.sessionId.localeCompare(b.sessionId))
  const childrenOf = (id: string): readonly S[] => children.get(id) ?? NONE
  return {
    attached,
    childrenOf,
    under(id) {
      const found: S[] = []
      const walk = (from: string) => { for (const child of childrenOf(from)) { found.push(child); walk(child.sessionId) } }
      walk(id)
      return found
    },
  }
}

export function quietCompletion(sessions: readonly SessionSummary[], id: string | undefined) {
  const child = sessions.find((row) => row.sessionId === id)
  if (!child?.launchedBy || child.lastHumanAt !== undefined) return false
  const owner = sessions.find((row) => row.sessionId === child.launchedBy)
  return !!owner && (["generating", "tool", "compacting", "cancelling", "waiting_approval"].includes(owner.state) || (owner.agents ?? 0) > 0)
}
