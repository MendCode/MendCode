/** A process-local admission queue. Account keys must not contain credentials. */
export type PauseClock = {
  now(): number
  setTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout>
  clearTimeout(timer: ReturnType<typeof setTimeout>): void
}

type Waiter = {
  signal: AbortSignal
  priority: "person" | "normal"
  notify?: (kind: "pause" | "near", delayMs: number) => void
  log?: (message: string) => void
  notifiedUntil: number
  resolve(ticket: PauseTicket): void
  reject(error: unknown): void
  abort(): void
}
type Account = {
  until: number
  nextStart: number
  generation: number
  rate: number
  successes: number
  starts: Start[]
  learned?: { count: number; notified: boolean }
  lastStart?: number
  recovering: boolean
  recoveryAt?: number
  expiredDuringPause: boolean
  draining: boolean
  persons: number
  waiters: Waiter[]
  timer?: ReturnType<typeof setTimeout>
}
type Start = { at: number }
export type PauseTicket = { key: string; generation: number; start: Start; credited?: boolean }

/** Local policy, not a provider-published limit. */
export const PACE = { windowMs: 60_000, burst: 40, initialRate: 60, successGroup: 10, increase: 6, ceiling: 180, reduction: 0.7, warning: 0.8, expiryMs: 900_000, priorityRun: 3 } as const

export function createNoticeGuard() {
  const reported = new Set<string>()
  return (kind: "pause" | "near" | "headers", notify: () => void, log?: (message: string) => void) => {
    try {
      notify()
    } catch {
      if (log === undefined || reported.has(kind)) return
      reported.add(kind)
      try {
        log(`[PROVIDER]: ${kind} notice failed`)
      } catch {
        reported.delete(kind)
      }
    }
  }
}

export function createProviderPause(clock: PauseClock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (timer) => clearTimeout(timer),
}) {
  const accounts = new Map<string, Account>()
  const guard = createNoticeGuard()
  const notify = (waiter: Waiter, kind: "pause" | "near", delayMs: number) => {
    guard(kind, () => waiter.notify?.(kind, delayMs), waiter.log)
  }
  const disarm = (account: Account) => {
    if (account.timer !== undefined) clock.clearTimeout(account.timer)
    delete account.timer
  }
  const prune = (account: Account, now: number) => {
    account.starts = account.starts.filter((start) => start.at > now - PACE.windowMs)
    if (account.recoveryAt !== undefined && now - account.recoveryAt >= PACE.expiryMs) {
      delete account.learned
      delete account.recoveryAt
      account.rate = Math.max(account.rate, PACE.initialRate)
      if (now >= account.until) account.recovering = false
      else account.expiredDuringPause = true
    }
    if (account.expiredDuringPause && now >= account.until) { account.expiredDuringPause = false; account.recovering = false }
    if (account.learned && account.starts.length < Math.ceil(PACE.warning * account.learned.count)) account.learned.notified = false
  }
  const interval = (account: Account) => Math.ceil(PACE.windowMs / account.rate)
  const recalculate = (account: Account) => {
    if (account.lastStart !== undefined) account.nextStart = account.lastStart + interval(account)
  }
  const pump = (key: string, account: Account) => {
    disarm(account)
    if (!account.waiters.length) { account.draining = false; return }
    const now = clock.now()
    prune(account, now)
    if (now < account.until) {
      const until = account.until
      const notices = account.waiters.filter((waiter) => waiter.notifiedUntil < until)
      for (const waiter of notices) waiter.notifiedUntil = until
      account.draining = true
      account.timer = clock.setTimeout(() => pump(key, account), until - now)
      for (const waiter of notices) {
        if (!waiter.signal.aborted && waiter.notifiedUntil === until) notify(waiter, "pause", until - now)
      }
      return
    }
    const free = !account.draining && !account.recovering && account.starts.length < PACE.burst
    if (!free && now < account.nextStart) {
      account.draining = true
      account.timer = clock.setTimeout(() => pump(key, account), account.nextStart - now)
      return
    }
    const person = account.waiters.findIndex((w) => w.priority === "person")
    const normal = account.waiters.findIndex((w) => w.priority === "normal")
    const index = person >= 0 && (normal < 0 || account.persons < PACE.priorityRun) ? person : normal
    const waiter = account.waiters.splice(index, 1)[0]!
    if (waiter.priority === "person" && normal >= 0) account.persons++
    else if (waiter.priority === "normal") account.persons = 0
    waiter.signal.removeEventListener("abort", waiter.abort)
    const start = { at: now }
    account.starts.push(start)
    account.lastStart = now
    account.nextStart = now + interval(account)
    const learned = account.learned
    const near = learned && !learned.notified && account.starts.length >= Math.ceil(PACE.warning * learned.count)
    if (near) learned.notified = true
    waiter.resolve({ key, generation: account.generation, start })
    if (account.waiters.length) pump(key, account)
    else account.draining = false
    if (near) notify(waiter, "near", 0)
  }
  return {
    acquire(key: string, priority: "person" | "normal", signal: AbortSignal, notify?: Waiter["notify"], log?: Waiter["log"]): Promise<PauseTicket> {
      if (signal.aborted) return Promise.reject(signal.reason)
      let account = accounts.get(key)
      if (!account) {
        account = { until: 0, nextStart: 0, generation: 0, waiters: [], rate: PACE.initialRate, successes: 0, starts: [], recovering: false, expiredDuringPause: false, draining: false, persons: 0 }
        accounts.set(key, account)
      }
      const current = account
      return new Promise((resolve, reject) => {
        const waiter: Waiter = {
          signal, resolve, reject, priority, notifiedUntil: 0,
          ...(notify ? { notify } : {}),
          ...(log ? { log } : {}),
          abort: () => {
            const index = current.waiters.indexOf(waiter)
            if (index < 0) return
            current.waiters.splice(index, 1)
            signal.removeEventListener("abort", waiter.abort)
            reject(signal.reason)
            pump(key, current)
          },
        }
        signal.addEventListener("abort", waiter.abort, { once: true })
        current.waiters.push(waiter)
        pump(key, current)
      })
    },
    limited(ticket: PauseTicket, delayMs: number): number {
      const account = accounts.get(ticket.key)
      if (!account) return 0
      const now = clock.now()
      prune(account, now)
      account.until = Math.max(account.until, now + Math.max(0, delayMs))
      account.recovering = true
      account.recoveryAt = now
      account.expiredDuringPause = false
      if (ticket.generation === account.generation) {
        const count = account.starts.length
        if (count) account.learned = { count: Math.min(account.learned?.count ?? count, count), notified: true }
        account.rate = Math.max(1, Math.floor(PACE.reduction * Math.min(account.rate, count || account.rate)))
        account.successes = 0
        account.generation++
        recalculate(account)
      }
      if (account.until > now) account.nextStart = account.until
      pump(ticket.key, account)
      return Math.max(0, account.until - now)
    },
    /** An admission cancelled before its HTTP send is not a request start. */
    cancelled(ticket: PauseTicket): void {
      const account = accounts.get(ticket.key)
      if (!account) return
      const index = account.starts.indexOf(ticket.start)
      if (index < 0) return
      const last = index === account.starts.length - 1
      account.starts.splice(index, 1)
      if (last) {
        const previous = account.starts.at(-1)
        if (previous) { account.lastStart = previous.at; recalculate(account) }
        else { delete account.lastStart; account.nextStart = 0 }
      }
      pump(ticket.key, account)
    },
    succeeded(ticket: PauseTicket): void {
      const account = accounts.get(ticket.key)
      if (!account || ticket.credited || ticket.generation !== account.generation) return
      prune(account, clock.now())
      ticket.credited = true
      if (++account.successes >= PACE.successGroup) {
        account.successes = 0
        const ceiling = account.learned ? Math.min(PACE.ceiling, Math.max(1, account.learned.count - 1)) : PACE.ceiling
        account.rate = Math.min(ceiling, account.rate + PACE.increase)
        recalculate(account)
        pump(ticket.key, account)
      }
    },
  }
}

export const providerPause = createProviderPause()
