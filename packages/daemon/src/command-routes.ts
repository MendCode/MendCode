/**
 * Which handler holds each `case "<command type>":` of its own source, so a command goes straight to the one that answers it
 * instead of calling the others first (each call of a handler the runtime let go compiles it again). Read once, from the
 * functions' source text; a label two handlers hold is left out, and a handler whose source the runtime does not give holds none.
 * The map is a hint: the caller still tries every handler when the routed one does not answer.
 */
export function routesOf<T extends (...args: never[]) => unknown>(handlers: readonly T[]): Map<string, T> {
  const owners = new Map<string, T | null>()
  for (const handler of handlers) {
    let source = ""
    try { source = Function.prototype.toString.call(handler) } catch { continue }
    for (const match of source.matchAll(/\bcase\s*"([^"\\]+)"\s*:/g)) {
      const label = match[1]!
      const owner = owners.get(label)
      owners.set(label, owner === undefined || owner === handler ? handler : null)
    }
  }
  const routes = new Map<string, T>()
  for (const [label, owner] of owners) if (owner) routes.set(label, owner)
  return routes
}
