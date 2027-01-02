type Metadata = { get(key: string): string | undefined; set(key: string, value: string): void }

/** How many sub-agents, or receipts, a conversation may add between two messages of a person. */
export const RUN_BUDGET = 256

/** When this data directory first ran a build whose budgets start again: older counts carry no time, so theirs is this one. */
const SINCE = "orchestration.budgets-since"
export function markRunBudgets(meta: Metadata, now: number) {
  if (meta.get(SINCE) === undefined) meta.set(SINCE, String(now))
}

/**
 * What a conversation used of a budget since a person last wrote in it (`wrote`, their message's time), kept as `<used> <wrote>`. The
 * budgets stop agents that go on by themselves, so a message from a person starts them again. A value without a time is an older build's,
 * which counted over the conversation's whole life: it stands until a person writes after the update.
 */
export function runBudget(meta: Metadata, key: string, wrote = 0) {
  const [count, since] = (meta.get(key) ?? "0").split(" ")
  const renewed = since === undefined ? wrote > Number(meta.get(SINCE) ?? 0) : since !== String(wrote)
  const used = renewed ? 0 : Number(count)
  return { spent: used >= RUN_BUDGET, spend: () => meta.set(key, `${used + 1} ${wrote}`) }
}
