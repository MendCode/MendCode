import type { SessionId } from "@mendcode/protocol"
import { shiftPlaced } from "@mendcode/protocol/wire"
import type { QueuedMessage, TurnInput } from "@mendcode/kernel"

/** `queueIds`: the messages it answers. */
type Note = { message: string; answer: string; queueIds?: readonly string[] }
type Ear = Parameters<NonNullable<TurnInput["onQueued"]>>[0]

const MESSAGE_CHARS = 300
const NOTES_MAX = 5
const clip = (text: string) => (text.length > MESSAGE_CHARS ? `${text.slice(0, MESSAGE_CHARS - 1)}…` : text)
// Quoted words never act as a file mention of the message they stand in.
const quote = (text: string) => `"${text.replace(/\s+/g, " ").replace(/@(?=\S)/g, "@ ").trim()}"`

const noteText = (notes: readonly Note[]) => [
  "[MendCode note: while you worked, a copy of this conversation answered the user, and you have not seen it until now.",
  ...notes.map((note) => `The user wrote ${quote(clip(note.message))} and was told ${quote(note.answer)}`),
  "Stay consistent with it, and say so if it was wrong. This note needs no reply.]",
].join("\n")

/**
 * What the user was told by a quick answer (`quick-reply.ts`) and the running agent does not know yet. It reaches the agent once: with the
 * next message it takes, on its own between two steps, or in front of its next turn. The transcript never shows it. Waiting notes are
 * kept in memory only; one the agent read is part of its own conversation from then on, like everything else it read.
 */
export function createSideNotes() {
  const waiting = new Map<SessionId, Note[]>()
  const ears = new Map<SessionId, Ear>()
  const take = (sessionId: SessionId) => {
    const notes = waiting.get(sessionId)
    waiting.delete(sessionId)
    return notes?.length ? noteText(notes) : undefined
  }
  return {
    add(sessionId: SessionId, note: Note) {
      waiting.set(sessionId, [...(waiting.get(sessionId) ?? []), note].slice(-NOTES_MAX))
      ears.get(sessionId)?.({ notice: true })
    },
    /** What the user was told and the agent has not read. */
    pending: (sessionId: SessionId): readonly Note[] => waiting.get(sessionId) ?? [],
    take,
    /** The user took back or rewrote a message before the agent read it: nothing is said of the old words. */
    withdraw(sessionId: SessionId, queueId: string) {
      const notes = waiting.get(sessionId)?.filter((note) => !note.queueIds?.includes(queueId))
      if (notes?.length) waiting.set(sessionId, notes)
      else waiting.delete(sessionId)
    },
    forget(sessionId: SessionId) { waiting.delete(sessionId) },
    /**
     * The turn's message intake with the notes in it. `whileTools`: the engine is another program (Claude Code) that reads what it is
     * handed with its running tools' results; handed a note at any other moment, it could answer it in a turn of its own.
     */
    attach(turn: TurnInput, whileTools: boolean): TurnInput {
      const { sessionId, takeQueued, onQueued } = turn
      if (!takeQueued) return turn
      return {
        ...turn,
        takeQueued: async (options): Promise<QueuedMessage | undefined> => {
          const queued = await takeQueued(options)
          if (!queued && (whileTools ? !options?.whileTools : options?.userOnly)) return undefined
          const note = take(sessionId)
          if (!note) return queued
          return queued ? { ...queued, text: `${note}\n\n${queued.text}`, attachments: shiftPlaced(queued.attachments, note.length + 2) } : { text: note, attachments: [] }
        },
        ...(onQueued ? { onQueued: (ear: Ear) => { ears.set(sessionId, ear); onQueued(ear) } } : {}),
      }
    },
    /** The turn is over: what it did not take waits for the next one. */
    detach(sessionId: SessionId) { ears.delete(sessionId) },
  }
}
