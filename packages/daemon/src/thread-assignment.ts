import type { QueueId, SessionId } from "@mendcode/protocol"
import { canonicalDir, type PeerStart, type ThreadPort } from "@mendcode/tools"
import { peerMessage, peerProject } from "./peers"
import type { createSessionStarter } from "./session-start"

type Proposal = { from: SessionId; preview: string; confirmed: boolean; valid(): boolean }

/** One pending card per host item, then one delivery to the newly allocated session. Neither is persisted. */
export function threadAssignments(deps: {
  starter: ReturnType<typeof createSessionStarter>
  info(id: SessionId): { directory: string; title: string } | undefined
  trusted(directory: string): boolean
  mode(id: SessionId): string | undefined
  queueId(): QueueId
  now(): number
}) {
  const pending = new Map<string, Proposal>()
  const first = new Map<SessionId, { queueId: QueueId; notice: string; valid(): boolean }>()
  let generation = 0

  function describe(from: SessionId, request: PeerStart) {
    const source = deps.info(from)
    const target = deps.starter.destination(from, request.directory)
    if (!source || !target.ok || !target.trusted || !deps.trusted(source.directory)) return
    const origin = canonicalDir(source.directory), destination = canonicalDir(target.directory)
    if (origin === destination || !request.text.trim() || request.text.length > 4000 || /[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(request.text)) return
    return `Open one new session and authorize only this task for its first turn. No extra permissions or further delegation.\nFrom: ${JSON.stringify(origin)} (${deps.mode(from)})\nTo: ${JSON.stringify(destination)} (${target.mode}, trusted)\nFolder: ${JSON.stringify(request.directory)}\nTitle: ${JSON.stringify(request.title ?? "")}${request.model ? `\nModel: ${JSON.stringify(`${request.model}${request.effort ? ` ${request.effort}` : ""}`)}` : ""}\nTask: ${JSON.stringify(request.text)}`
  }

  function port(from: SessionId, base: ThreadPort): ThreadPort {
    return {
      ...base,
      canAssign: request => !!describe(from, request),
      proposedAssignment(id, preview) {
        const p = pending.get(id)
        return p?.from === from && p.preview === preview
      },
      assignmentPreview(request, signal) {
        const id = request.callId
        if (!id) return
        pending.delete(id)
        const preview = describe(from, request)
        if (!preview || signal.aborted) return
        const expires = deps.now() + 300_000
        const issued = generation
        const proposal: Proposal = { from, preview, confirmed: false, valid: () => issued === generation && !signal.aborted && deps.now() < expires && describe(from, request) === preview }
        pending.set(id, proposal)
        return preview
      },
      confirmAssignment(id, preview) {
        const p = pending.get(id)
        if (p && p.from === from && p.preview === preview && p.valid()) p.confirmed = true
      },
      async start(request) {
        const id = request.callId
        const p = id ? pending.get(id) : undefined
        if (id) pending.delete(id)
        if (!base.start) return { ok: false, message: "starting sessions is unavailable" }
        if (!p && (!id || !describe(from, request))) return base.start(request)
        if (!p?.confirmed || p.from !== from || !p.valid() || describe(from, request) !== p.preview) return { ok: false, message: "Task approval missing or changed; request a new approval in the originating terminal." }
        let opened: SessionId | undefined
        try {
          return await base.start({ ...request, onOpened(id) {
            const to = opened = id as SessionId
            const source = deps.info(from), target = deps.info(to)
            const expected = deps.starter.destination(from, request.directory)
            if (!source || !target || !expected.ok || target.directory !== expected.directory || !p.valid()) return
            const notice = peerMessage({ from, title: source.title, project: peerProject(target.directory, source.directory), opened: true, text: request.text.trim() })
            first.set(to, { queueId: deps.queueId(), notice, valid: () => p.valid() && deps.mode(to) === expected.mode && deps.info(to)?.directory === expected.directory })
          } })
        } finally { if (opened) first.delete(opened) }
      },
    }
  }
  return {
    port,
    awaiting(from: SessionId, id: string) { return pending.get(id)?.from === from },
    clear() { generation++; first.clear() },
    delivery(to: SessionId) { return first.get(to)?.queueId },
    end(from: SessionId) { for (const [id, p] of pending) if (p.from === from) pending.delete(id) },
    take(to: SessionId, queueId: string | undefined, text: string, synthetic: boolean) {
      const entry = first.get(to)
      first.delete(to)
      return !!entry && entry.queueId === queueId && synthetic && entry.notice === text && entry.valid()
    },
  }
}
