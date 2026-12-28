type Metadata = { get(key: string): string | undefined; set(key: string, value: string): void }

/** How many sub-agents, or receipts, a conversation may add between two messages of a person. */
export const RUN_BUDGET = 256

/**
 * What a conversation used of a budget since a person last wrote in it (`wrote`, their message's time), kept as `<used> <wrote>`. The
 * budgets stop agents that go on by themselves, so a message from a person starts them again. A value without a time is an older build's,
 * which counted over the conversation's whole life.
 */
export function runBudget(meta: Metadata, key: string, wrote = 0) {
  const [count, since = "0"] = (meta.get(key) ?? "0").split(" ")
  const used = since === String(wrote) ? Number(count) : 0
  return { spent: used >= RUN_BUDGET, spend: () => meta.set(key, `${used + 1} ${wrote}`) }
}
