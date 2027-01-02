import { formatHuddleMessage, type createHuddleStore } from "../../store/src/huddles"

export { formatHuddleMessage }

export function createHuddleCore(store: ReturnType<typeof createHuddleStore>) {
  return {
    create: store.create,
    addMember: store.addMember,
    forSession(session: string) {
      return {
        list: () => store.list(session),
        leave: (room: string) => store.leave(session, room),
        post: (room: string, input: unknown) => store.post(session, room, input),
        open: (room: string, number: number) => store.open(session, room, number),
        pending: (room: string, maxBytes?: number) => store.pending(session, room, maxBytes, "fullFallback"),
        confirm: (room: string, receipt: string) => store.confirm(session, room, receipt),
        reserve: (room: string, input: unknown) => store.reserve(session, room, input),
        release: (room: string, input: unknown) => store.release(session, room, input),
        checkWrite: (room: string, input: unknown) => store.checkWrite(session, room, input),
      }
    },
  }
}
