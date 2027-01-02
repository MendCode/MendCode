import type { Database } from "bun:sqlite"
import type { PackCommit } from "../../store/src/blobs"

const HOUR = 3_600_000
export type ColdRequest = { dir: string; projectsDir: string; cutoff: number; now: number; images: boolean; progress?: string; recovery?: string }
type Request = ColdRequest
export type ColdReply = { ok: boolean; defer?: boolean; compress?: string; cancel?: boolean; received?: boolean }
export type ColdMessage = { ready?: boolean; ids?: string[]; delay?: number; error?: string; progress?: string; text?: string; frame?: string; claude?: string; image?: string; commit?: PackCommit; sizes?: { before: number; after: number; logs?: { project: string; mtime: number }[] }; warning?: string }
type Session = { id: string; bytes: number; updatedAt: number; active: boolean; externalId?: string | null; images: string[] }
type Cursor = { bytes: number; id: string; part: string }
type Progress = { cursor: Cursor | null; starts: number[]; resume: number }
type Dependencies = {
  sessions(): Session[]
  allow(ids: string[]): Promise<boolean | "defer">
  packBlob(sha: string): unknown
  packClaudeSession(externalId: string): unknown
  packColdSession(id: string): unknown
  load(): Progress | undefined
  save(state: Progress): void
  limit?: number
}

/** Stable ordering uses original sizes, not the bytes left after packing. One checkpoint for the whole sweep. */
export async function coldStep({ now, cutoff }: Pick<Request, "now" | "cutoff">, deps: Dependencies): Promise<number> {
  const state = deps.load() ?? { cursor: null, starts: [], resume: 0 }
  if (state.resume > now) return state.resume - now
  const starts = state.starts.filter(at => at > now - HOUR)
  const limit = deps.limit ?? 360
  if (starts.length >= limit) return starts[0]! + HOUR - now
  const rows = deps.sessions().sort((a, b) => b.bytes - a.bytes || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const owners = new Map<string, Session[]>()
  for (const row of rows) {
    for (const key of [...new Set(row.images), ...(row.externalId ? [`claude:${row.externalId}`] : [])]) {
      const group = owners.get(key) ?? []
      group.push(row)
      owners.set(key, group)
    }
  }
  const asleep = (row: Session) => !row.active && row.updatedAt <= cutoff
  const last = state.cursor
  for (const row of rows) {
    const { id, bytes } = row
    if (!asleep(row) || (last && (bytes > last.bytes || (bytes === last.bytes && id < last.id)))) continue
    const parts = ["0", ...(row.externalId ? ["1"] : []), ...row.images.sort().map(sha => `2${sha}`)]
    for (const part of parts) {
      if (last && last.id === id && part <= last.part) continue
      const group = part === "0" ? [row] : owners.get(part === "1" ? `claude:${row.externalId}` : part.slice(1))!
      if (group[0] !== row || !group.every(asleep)) continue
      const cursor = { bytes, id, part }
      const allowed = await deps.allow(group.map(owner => owner.id))
      if (allowed === "defer") return 60_000
      if (!allowed) {
        // A held owner is skipped for this sweep; a busy daemon defers the whole step.
        deps.save({ cursor, starts, resume: 0 })
        return 0
      }
      starts.push(now)
      deps.save({ cursor: last, starts, resume: 0 })
      try {
        if (part === "0") await deps.packColdSession(id)
        else if (part === "1") await deps.packClaudeSession(row.externalId!)
        else await deps.packBlob(part.slice(1))
      } finally {
        // A bad file cannot starve the rest. A hard cut before this write replays the idempotent operation.
        deps.save({ cursor, starts, resume: 0 })
      }
      return starts.length >= limit ? starts[0]! + HOUR - now : 0
    }
  }
  deps.save({ cursor: null, starts, resume: now + 24 * HOUR })
  return 24 * HOUR
}

function inventory(db: Database, request: Request): Session[] {
  // Never truncate a set of owners: an omitted active co-owner would permit eviction.
  const maxSessions = 50_000, maxRefs = 100_000
  // Use the indexed sequence counter as a text size proxy, never scan transcript payloads per image.
  const rows = db.query<Omit<Session, "images" | "active"> & { active: number }, []>(`SELECT s.id, s.last_seq * 256 AS bytes,
    max(s.updated_at, s.created_at, coalesce(d.updated_at,0)) AS updatedAt, e.external_id AS externalId,
    (s.active_turn IS NOT NULL OR EXISTS (SELECT 1 FROM queue_items q WHERE q.session_id=s.id)) AS active
    FROM sessions s LEFT JOIN drafts d ON d.session_id=s.id LEFT JOIN engine_bindings e ON e.session_id=s.id AND e.engine='claude' LIMIT ${maxSessions + 1}`).all()
  if (rows.length > maxSessions) throw new Error("[COLD]: session inventory exceeds memory budget; no data changed")
  const sessions = new Map<string, Session>(rows.map(row => [row.id, { ...row, externalId: request.projectsDir ? row.externalId ?? null : null, active: Boolean(row.active), images: [] }]))
  if (!request.images) return [...sessions.values()]
  const refs = db.query<{ id: string; sha: string; bytes: number }, []>(`SELECT r.session_id AS id, b.sha256 AS sha, b.bytes FROM (
    SELECT session_id, sha256 FROM blob_refs UNION SELECT session_id, json_extract(value,'$.sha256') FROM drafts,json_each(drafts.attachments_json)
    UNION SELECT session_id, json_extract(value,'$.sha256') FROM queue_items,json_each(queue_items.attachments)
    ) r JOIN blobs b ON b.sha256=r.sha256 WHERE b.mime='image/png'`)
  let count = 0
  for (const ref of refs.iterate()) {
    if (++count > maxRefs) throw new Error("[COLD]: image inventory exceeds memory budget; no data changed")
    const row = sessions.get(ref.id)
    if (!row || !/^[0-9a-f]{64}$/.test(ref.sha)) throw new Error("[COLD]: invalid image reference")
    row.images.push(ref.sha)
    row.bytes += ref.bytes
  }
  return [...sessions.values()]
}

async function work(request: Request, signal: AbortSignal) {
  const { join } = await import("node:path")
  const { Database } = await import("bun:sqlite")
  const db = new Database(join(request.dir, "mendd.db"), { readonly: true, strict: true })
  function ask(message: ColdMessage) {
    return new Promise<ColdReply>((resolve, reject) => {
      if (!process.connected || signal.aborted) return resolve({ ok: false, defer: true })
      const lost = () => { process.off("message", receive); reject(new Error("[COLD]: daemon disconnected")) }
      const receive = (reply: unknown) => { process.off("disconnect", lost); resolve(reply as ColdReply) }
      process.once("disconnect", lost)
      process.once("message", receive)
      process.send!(message)
    })
  }
  try {
    const version = () => db.query<{ data_version: number }, []>("PRAGMA data_version").get()!.data_version
    const before = version()
    const current = () => process.connected === true && !signal.aborted && version() === before
    let owners: string[] = []
    const coldDir = join(request.dir, "claude-cold")
    // A store handle or encryption key must never cross IPC. The daemon admits only a plain,
    // settled store and refuses privacy switches until this child exits.
    async function privacyFiles() {
      const { createSealedFiles } = await import("../../store/src/sealed-file")
      return { enabled: () => false, sealed: createSealedFiles(request.dir, "chats", () => true), warn: (warning: string) => { process.send?.({ warning }) } }
    }
    if (request.recovery) {
      const { restoreClaudeSession } = await import("./claude-cold/pack")
      await restoreClaudeSession({ projectsDir: request.projectsDir, coldDir, externalId: request.recovery, privacy: await privacyFiles() })
      return 0
    }
    return await coldStep(request, {
      sessions: () => inventory(db, request),
      load: () => request.progress ? JSON.parse(request.progress) as Progress : undefined,
      save: state => { if (process.connected) process.send!({ progress: JSON.stringify(state) }) },
      async allow(ids) {
        owners = ids
        const reply = await ask({ ids })
        return !current() || reply.defer ? "defer" : reply.ok
      },
      async packBlob(sha) {
        if (!request.images || !current()) return
        const { createBlobFiles } = await import("../../store/src/blobs")
        const files = createBlobFiles(join(request.dir, "blobs"), await privacyFiles())
        const finish = files.preparePack(sha)
        if (!finish || !(await ask({ ids: owners, image: sha })).ok) return
        const result = finish(current)
        if (result && current()) await ask({ ids: owners, image: sha, commit: result.commit, sizes: { before: result.before, after: result.after } })
      },
      async packClaudeSession(externalId) {
        if (!current() || !(await ask({ ids: owners, claude: externalId })).ok) return
        const { packClaudeSession } = await import("./claude-cold/pack")
        const stillCold = async () => current() && (await ask({ ids: owners })).ok && current()
        await packClaudeSession({ projectsDir: request.projectsDir, coldDir, externalId, stillCold, signal, cutoff: request.cutoff, privacy: await privacyFiles(),
          indexed: async sizes => current() && (await ask({ claude: externalId, sizes })).ok,
        })
      },
      async packColdSession(id) {
        // The daemon owns the cursor, isCold/allow checks and short SQL transactions.
        const { compressCold } = await import("../../store/src/cold-text")
        let reply = await ask({ text: id })
        while (reply.compress !== undefined) {
          const raw = Buffer.from(reply.compress, "base64")
          if (raw.length > 512 * 1024) throw new Error("[COLD]: oversized compression slice")
          reply = await ask({ frame: Buffer.from(compressCold(raw)).toString("base64") })
        }
      },
    })
  } finally { db.close() }
}

/** Also the entry point for the standalone executable's private __cold-storage dispatch. */
export async function coldWorkerMain() {
  if (!process.send || !process.connected) throw new Error("[COLD]: missing daemon IPC")
  const request = await new Promise<Request>((resolve, reject) => {
    const lost = () => reject(new Error("[COLD]: daemon disconnected before selection"))
    process.once("disconnect", lost)
    process.once("message", (data: unknown) => { process.off("disconnect", lost); resolve(data as Request) })
    process.send!({ ready: true })
  })
  const controller = new AbortController()
  const cancel = (reply: unknown) => { if ((reply as ColdReply).cancel) controller.abort() }
  process.on("message", cancel)
  process.once("disconnect", () => controller.abort())
  // An explicit acknowledgement also works on runtimes without a send-completion callback.
  function finish(message: ColdMessage) {
    return new Promise<void>(resolve => {
      if (!process.connected) return resolve()
      const received = (data: unknown) => { if ((data as ColdReply).received) done() }
      const done = () => { process.off("message", received); process.off("disconnect", done); resolve() }
      process.on("message", received)
      process.once("disconnect", done)
      process.send!(message)
    })
  }
  try {
    const { setPriority } = await import("node:os")
    try { setPriority(0, 15) } catch { /* started at a lower priority already: it cannot be raised */ }
    const delay = await work(request, controller.signal)
    await finish({ delay })
  } catch (error) {
    await finish({ error: error instanceof Error ? error.message : String(error) })
  } finally { process.off("message", cancel); if (process.connected) process.disconnect?.() }
}

if (import.meta.main) await coldWorkerMain()
