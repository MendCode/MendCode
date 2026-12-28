type Metadata = { get(key: string): string | undefined; set(key: string, value: string): void }

/** How many sub-agents, or receipts, a conversation may add between two messages of a person. */
export const RUN_BUDGET = 256

/**
 * What a conversation used of a budget since a person last wrote in it (`wrote`, their message's time), kept as `<used> <wrote>`. The
 * budgets stop agents that go on by themselves, so a message from a person starts them again. A value without a time is an older build's,
 * which counted over the conversation's whole life: `startedSince` says how much of it came after that message.
 */
export function runBudget(meta: Metadata, key: string, wrote = 0, startedSince: (wrote: number) => number = () => 0) {
  const [count, since] = (meta.get(key) ?? `0 ${wrote}`).split(" ")
  const used = since === undefined && wrote > 0 ? startedSince(wrote) : since === undefined || since === String(wrote) ? Number(count) : 0
  return { spent: used >= RUN_BUDGET, spend: () => meta.set(key, `${used + 1} ${wrote}`) }
}
