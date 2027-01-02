import type { CommandReply } from "@mendcode/client"

type Ask = { type: "bot.list"; fresh?: boolean; bot?: string }
const inFlight = new WeakMap<object, Map<string, Promise<CommandReply>>>()

/**
 * One `bot.list` at a time per terminal: the left list and the home's Bots block both ask in their first frames, in either order,
 * and a second request while one is on its way takes the same answer instead of making the daemon do the work twice.
 * `fresh` waits for the apps the bots live in (`bot`: one of them, with its own chats read again); a daemon that does not know the
 * word gets the plain question.
 */
export function askBotList(input: { send(command: Ask): Promise<CommandReply> }, { fresh = false, bot }: { fresh?: boolean; bot?: string } = {}): Promise<CommandReply> {
  const asks = inFlight.get(input) ?? new Map<string, Promise<CommandReply>>()
  inFlight.set(input, asks)
  const key = `${fresh}:${bot ?? ""}`
  const held = asks.get(key)
  if (held) return held
  const plain = () => input.send({ type: "bot.list" })
  const asked = (fresh ? input.send({ type: "bot.list", fresh, ...(bot ? { bot } : {}) }).then((reply) => reply.ok ? reply : plain()) : plain()).finally(() => asks.delete(key))
  asks.set(key, asked)
  return asked
}
