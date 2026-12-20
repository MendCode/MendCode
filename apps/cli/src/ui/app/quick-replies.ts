/** Short answers to messages typed while a turn ran (`quick.reply`, docs/sessions.md): kept by this terminal only, each under its message. */
export type QuickReply = { queueId: string; message: string; sentAt: number; text: string }

const KEPT = 50
const squash = (text: string) => text.replace(/\s+/g, " ").trim()

export function createQuickReplies() {
  const replies: Array<QuickReply & { itemId?: string }> = []
  return {
    add(reply: QuickReply) {
      replies.push({ ...reply, message: squash(reply.message) })
      if (replies.length > KEPT) replies.shift()
    },
    /** The answer to a message that still waits in the queue. */
    queued: (queueId: string) => replies.find((reply) => reply.queueId === queueId)?.text,
    /** The answer to a message in the chat: the first one with its words that entered the chat after it was sent. */
    under(block: { itemId: string; text: string; at?: number | undefined }): string | undefined {
      if (!replies.length) return undefined
      const bound = replies.find((reply) => reply.itemId === block.itemId)
      if (bound) return bound.text
      const shown = squash(block.text.slice(0, 400))
      const found = replies.find((reply) => reply.itemId === undefined && (block.at ?? 0) >= reply.sentAt && reply.message !== "" && shown.startsWith(reply.message))
      if (found) found.itemId = block.itemId
      return found?.text
    },
  }
}
