import type { SessionId, TaskRecord } from "@mendcode/protocol"

type Ancestors = { rootId: SessionId; read(ids: SessionId[]): { id: SessionId; parentId: SessionId }[] }

export function activeDescendants(sessionId: SessionId, readActive: () => TaskRecord[], readParent?: (id: SessionId) => TaskRecord | undefined, bulk?: Ancestors): TaskRecord[] {
  const snapshot = readActive()
  const rows = bulk ? snapshot.filter((row) => row.rootId === bulk.rootId) : snapshot
  const byParent = new Map<SessionId, TaskRecord[]>()
  for (const row of rows) {
    const bucket = byParent.get(row.parentId) ?? []
    bucket.push(row)
    byParent.set(row.parentId, bucket)
  }
  const seen = new Set<SessionId>([sessionId])
  const queue = [sessionId]
  const found: TaskRecord[] = []
  const add = (row: TaskRecord) => {
    if (seen.has(row.taskId)) return
    seen.add(row.taskId)
    found.push(row)
    queue.push(row.taskId)
  }
  for (const row of rows) if (row.rootId === sessionId) add(row)
  for (let i = 0; i < queue.length; i++) for (const row of byParent.get(queue[i]!) ?? []) add(row)
  if (readParent || bulk) {
    const parents = new Map(rows.map((row) => [row.taskId, row.parentId]))
    if (bulk) {
      const missing = new Set<SessionId>()
      for (const { parentId } of rows) if (parentId !== sessionId && parentId !== bulk.rootId && !parents.has(parentId)) missing.add(parentId)
      const seeds = [...missing]
      for (let i = 0; i < seeds.length; i += 500) {
        for (const link of bulk.read(seeds.slice(i, i + 500))) parents.set(link.id, link.parentId)
      }
    }
    const belongs = new Map<SessionId, boolean>([[sessionId, true]])
    for (const row of rows) {
      if (seen.has(row.taskId)) continue
      const path: SessionId[] = []
      const visiting = new Set<SessionId>()
      let id = row.parentId
      while (!belongs.has(id) && !visiting.has(id)) {
        visiting.add(id)
        path.push(id)
        const parent = parents.get(id) ?? (bulk ? undefined : readParent?.(id)?.parentId)
        if (!parent) break
        id = parent
      }
      const match = belongs.get(id) === true
      for (const ancestor of path) belongs.set(ancestor, match)
      belongs.set(row.taskId, match)
      if (match) add(row)
    }
  }
  return found
}
