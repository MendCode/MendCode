/** The first lines of the `<mendcode_memory>` block (memory.ts): where the part of the system prompt chosen per prompt begins. */
export const MEMORY_BLOCK_HEAD = "<mendcode_memory>\nFacts and preferences the user saved for you. Follow them unless the user says otherwise now."

/**
 * The system prompt cut where the memory block starts: `stable` is the same for every call of a session (base prompt, project
 * instructions, skills, tools line), `chosen` is what may change between turns (the memory block picked for the prompt and what
 * follows it). Without a memory block everything is stable.
 */
export function splitSystem(system: string): { stable: string; chosen: string } {
  const at = system.lastIndexOf(MEMORY_BLOCK_HEAD)
  if (at < 0) return { stable: system, chosen: "" }
  return { stable: system.slice(0, at).trimEnd(), chosen: system.slice(at) }
}
