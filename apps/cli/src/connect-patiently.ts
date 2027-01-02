/**
 * A daemon too busy to answer the handshake in time (its own work, a low priority) is waited for: the client is built
 * again and asked again, instead of the terminal closing with a stack trace. Anything else (an older build, a refused secret) fails at once.
 */
export const CONNECT_ATTEMPTS = 8

const TRANSIENT = /no reply to hello within|connection timeout|connection closed|ECONNREFUSED|ECONNRESET/

export function isTransientConnectError(error: unknown) {
  return TRANSIENT.test(error instanceof Error ? error.message : String(error))
}

/** What is known of a daemon that has not answered yet: which process it is and whether it runs slowed. The cause is said only when it was read. */
export function slowDaemonNote(daemon: { pid: number; nice: number } | undefined) {
  if (!daemon) return "the daemon has not answered yet; still trying…"
  if (daemon.nice > 0) return `the daemon (process ${daemon.pid}) runs at low priority (nice ${daemon.nice}) and is slow to answer; still trying…`
  return `the daemon (process ${daemon.pid}) is busy and has not answered yet; still trying…`
}

export async function connectPatiently<C extends { connect(): Promise<void>; close(): void }>(input: {
  build: () => C
  onWait?: (attempt: number, error: unknown) => void
  attempts?: number
  delayMs?: (attempt: number) => number
}): Promise<C> {
  const { build, onWait, attempts = CONNECT_ATTEMPTS, delayMs = (attempt) => Math.min(5_000, 500 * 2 ** attempt) } = input
  for (let attempt = 1; ; attempt++) {
    const client = build()
    try {
      await client.connect()
      return client
    } catch (error) {
      client.close()
      if (attempt >= attempts || !isTransientConnectError(error)) throw error
      onWait?.(attempt, error)
      await Bun.sleep(delayMs(attempt))
    }
  }
}

const SLOW_START = /did not start within/

/** A daemon that is still coming up (a loaded machine, a first start) is waited for again instead of ending the terminal at the first deadline. */
export async function startPatiently<T>(input: { start: () => Promise<T>; onWait?: (attempt: number) => void; attempts?: number }): Promise<T> {
  const { start, onWait, attempts = 3 } = input
  for (let attempt = 1; ; attempt++) {
    try {
      return await start()
    } catch (error) {
      if (attempt >= attempts || !SLOW_START.test(error instanceof Error ? error.message : String(error))) throw error
      onWait?.(attempt)
    }
  }
}

type StartOutput = { isTTY?: boolean; rows?: number; columns?: number; write(text: string): unknown }

/**
 * Where the start says it is still waiting. Normally a line on stderr, before the terminal is touched. A process `/restart` started
 * finds the previous process's frame still on the alternate screen, its own not drawn yet: a line written there lands in the middle
 * of that frame (in the prompt row, where the cursor was), so it goes on the frame's last row, dimmed, with the cursor put back.
 * The first frame paints over it. `leave` gives the shell's screen back before an error is printed.
 */
export function startNoteWriter({ handingOver, out, err }: { handingOver: boolean; out: StartOutput; err: StartOutput }) {
  let inFrame = handingOver && out.isTTY === true
  return {
    say(text: string) {
      if (!inFrame) return void err.write(`mendcode: ${text}\n`)
      // One row and no more: a longer note would wrap on the last row and scroll the frame under it.
      const shown = [...text.replace(/\s+/g, " ")].slice(0, Math.max(0, (out.columns ?? 80) - 2)).join("")
      out.write(`\x1b7\x1b[${Math.max(1, out.rows ?? 24)};1H\x1b[2K\x1b[2m ${shown}\x1b[22m\x1b8`)
    },
    leave() {
      if (!inFrame) return
      inFrame = false
      out.write("\x1b[?25h\x1b[?1049l")
    },
  }
}

/** What the terminal prints when its daemon cannot be reached at start: a readable line, never the error's source frame. */
export function startFailureMessage(error: unknown, dir: string) {
  const text = (error instanceof Error ? error.message : String(error)).replace(/^(\[(CLI|CLIENT)\]: )+/, "")
  return `error: ${text}\n${SLOW_START.test(text) ? `The daemon's own output is in ${dir}/logs (mendcode daemon logs); run mendcode again to retry.\n` : ""}`
}
