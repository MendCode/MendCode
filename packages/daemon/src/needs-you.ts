import type { SessionId } from "@mendcode/protocol"
import { redactSecrets } from "@mendcode/protocol/wire"

type Meta = { list(prefix: string, limit: number): Array<{ key: string; value: string }>; delete(key: string): void; set(key: string, value: string): void }
type Notice = { id: string; sessionId: SessionId; text: string; createdAt: number; link?: string }
const KEY = "needs-you.v1:"
const controls = /[\p{Cc}\p{Cf}]/gu

function safeLink(value: string) {
  if (!value || value.length > 512 || /[\p{Cc}\p{Cf}\\?#%]/u.test(value) || redactSecrets(value).count) return
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value)
      if (!url.username && !url.password && url.href.length <= 512) return url.href
    } catch {}
    return
  }
  if (!/[:~]/.test(value) && value.split("/").every((part) => part.trim() && part.trim() !== ".." && part !== ".")) return value
}

// No in-memory mirror. Read, check and replace synchronously, including across tool calls.
export function inbox(meta: Meta, changed: (sessionId: SessionId) => void, exists?: (id: SessionId) => boolean) {
  const list = () => meta.list(KEY, 100).map(({ value }) => JSON.parse(value) as Notice).sort((a, b) => b.createdAt - a.createdAt)
  return {
    list,
    dismiss(id: string) {
      const items = list()
      const notice = items.find((item) => item.id === id)
      if (!notice) return false
      meta.delete(KEY + notice.id)
      changed(notice.sessionId)
      return true
    },
    add(sessionId: SessionId, message: string, target: string | undefined, createdAt: number) {
      const text = message.replace(controls, " ").replace(/\s+/g, " ").trim()
      const link = target === undefined ? undefined : safeLink(target.trim())
      if (!text || text.length > 240 || /https?:\/\/|\b(?:password|token|secret|api[_-]?key)\s*[:=]/i.test(text) || redactSecrets(message).count || redactSecrets(text).count || (target !== undefined && !link)) return "Use a short, non-sensitive sentence and a plain web URL or project-relative path."
      const items = list().filter((item) => {
        if (!exists || exists(item.sessionId)) return true
        meta.delete(KEY + item.id)
        return false
      })
      const mine = items.filter((item) => item.sessionId === sessionId)
      if (mine.some((item) => item.text === text && item.link === link)) return
      if (items.length >= 100 || mine.length >= 5) return "The attention inbox is full. Do not retry."
      const id = crypto.randomUUID()
      const value = JSON.stringify({ id, sessionId, text, ...(link ? { link } : {}), createdAt })
      if (value.length > 500) return "Shorten the notice or link."
      meta.set(KEY + id, value)
      changed(sessionId)
    },
  }
}
