/** Quota readings are observations, not live balances. Shared without loading schemas. */
export const QUOTA_MAX_AGE_MS = 15 * 60_000
export function quotaFresh(fetchedAt: number, now: number) {
  return Number.isFinite(fetchedAt) && fetchedAt <= now && now - fetchedAt <= QUOTA_MAX_AGE_MS
}

/** What a quota snapshot must carry to be read (the shape of the `quota.snapshot` event, without loading its schema). */
export type QuotaSnapshotLike = Readonly<{
  provider: string
  windows: ReadonlyArray<Readonly<{ id: string; label: string; usedPercent: number; resetsAt?: number | undefined; windowMinutes?: number | undefined }>>
  fetchedAt: number
  source: string
  resetCredits?: Readonly<{ available: number; usableNow: number; expiresAt?: readonly number[] | undefined }> | undefined
}>

/**
 * A new reading that does not speak of reset credits (a turn's response headers) keeps the ones the provider's last reading listed:
 * only a reading that lists them (the usage page) changes them.
 */
export function keepResetCredits<T extends { type: string; provider?: string; resetCredits?: unknown }>(next: T, previous: readonly QuotaSnapshotLike[]): T {
  if (next.type !== "quota.snapshot" || next.resetCredits !== undefined) return next
  const kept = previous.find((snapshot) => snapshot.provider === next.provider)?.resetCredits
  return kept ? { ...next, resetCredits: kept } : next
}

/** A reset credit that expires within this is said as expiring soon (highlighted). */
export const RESET_CREDIT_SOON_MS = 24 * 3_600_000

/**
 * The early resets a provider granted, as the footer and `mendcode usage` say them: how many are left now, when the nearest one
 * expires, and how many expire within RESET_CREDIT_SOON_MS. With dates, one that already expired is not counted; without them, the
 * provider's count is shown as it said it. Undefined when there is none.
 */
export function resetCreditsSummary(snapshot: QuotaSnapshotLike, now: number): { available: number; nextExpiresAt?: number; expiringSoon: number } | undefined {
  const credits = snapshot.resetCredits
  if (!credits) return undefined
  const dated = credits.expiresAt?.filter((at) => at > now).sort((a, b) => a - b)
  const available = dated && credits.expiresAt!.length ? dated.length : credits.available
  if (available <= 0) return undefined
  return { available, ...(dated?.length ? { nextExpiresAt: dated[0]! } : {}), expiringSoon: dated?.filter((at) => at - now <= RESET_CREDIT_SOON_MS).length ?? 0 }
}

/**
 * One provider window as MendCode last observed it. Percentages are whole and clamped to 0..100. A window the provider never reported is
 * not listed at all, so a missing entry means unknown, never 0 or 100. `stale` is true when the observation is older than
 * `QUOTA_MAX_AGE_MS` or the window it belongs to has already reset: the numbers then describe the past and `ageMs` says how far.
 */
export type QuotaReading = Readonly<{
  provider: string
  /** The window's label as the provider names its length: `5h`, `7d`. */
  window: string
  windowId: string
  windowMinutes?: number
  usedPercent: number
  leftPercent: number
  /** Epoch ms the window resets, when the provider said. */
  resetsAt?: number
  /** Epoch ms of the response or event that carried the numbers. */
  observedAt: number
  ageMs: number
  stale: boolean
  source: string
}>

/** The readings of every window of every snapshot, in the order given. */
export function quotaReadings(snapshots: readonly QuotaSnapshotLike[], now: number): QuotaReading[] {
  return snapshots.flatMap((snapshot) => snapshot.windows.map((window): QuotaReading => {
    const used = Math.round(Math.min(100, Math.max(0, window.usedPercent)))
    const ended = window.resetsAt !== undefined && window.resetsAt <= now
    return {
      provider: snapshot.provider,
      window: window.label,
      windowId: window.id,
      ...(window.windowMinutes !== undefined ? { windowMinutes: window.windowMinutes } : {}),
      usedPercent: used,
      leftPercent: 100 - used,
      ...(window.resetsAt !== undefined ? { resetsAt: window.resetsAt } : {}),
      observedAt: snapshot.fetchedAt,
      ageMs: Math.max(0, now - snapshot.fetchedAt),
      stale: ended || !quotaFresh(snapshot.fetchedAt, now),
      source: snapshot.source,
    }
  }))
}

/** A drop of this many points in a window that has not reached its reset is the provider resetting it early. */
export const EARLY_RESET_DROP = 15
/** A reset time moved later by at least this much, inside a window that has not ended, is a new window: the provider reset it early. */
const EARLY_RESET_MOVE_MS = 3_600_000
/** How long the footer says a window was reset early. */
export const EARLY_RESET_SHOWN_MS = 5 * 60_000

/**
 * The windows (their labels) a provider reset before their time, comparing its previous reading with a new one: the window had not
 * reached its own reset when the new reading was taken, and either its usage fell by EARLY_RESET_DROP points or more, or its reset
 * moved an hour or more later. A bonus reset or a "reset now" the provider grants arrives this way, since no provider sends an event
 * for it. A window that reached its reset on time is not an early one.
 */
export function earlyResets(previous: QuotaSnapshotLike | undefined, next: QuotaSnapshotLike): string[] {
  if (!previous || previous.provider !== next.provider || next.fetchedAt < previous.fetchedAt) return []
  return next.windows.flatMap((window) => {
    const before = previous.windows.find((entry) => entry.id === window.id)
    if (!before || before.resetsAt === undefined || before.resetsAt <= next.fetchedAt) return []
    const dropped = before.usedPercent - window.usedPercent >= EARLY_RESET_DROP
    const moved = window.resetsAt !== undefined && window.resetsAt - before.resetsAt >= EARLY_RESET_MOVE_MS
    return dropped || moved ? [window.label] : []
  })
}

/** A span of time in its two largest units, as short as it reads: `5d11h`, `3h20m`, `45m`, `<1m`. */
export function shortSpan(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  if (minutes < 1) return "<1m"
  const days = Math.floor(minutes / 1_440)
  const hours = Math.floor((minutes % 1_440) / 60)
  const rest = minutes % 60
  if (days) return `${days}d${hours ? `${hours}h` : ""}`
  if (hours) return `${hours}h${rest ? `${rest}m` : ""}`
  return `${rest}m`
}
