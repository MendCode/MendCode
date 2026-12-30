import { types } from "node:util"
import type { ToolSpec } from "./provider"

/** Start immediately, preserving the transport's asynchronous error boundary. */
export async function prepareRequest<T>(signal: AbortSignal, prepare: () => T): Promise<T> {
  signal.throwIfAborted()
  return prepare()
}

/** Only intern trees that JSON can round-trip without running user code or losing data. */
function plainJson(value: unknown, seen = new WeakSet<object>()): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true
  if (typeof value === "number") return Number.isFinite(value) && !Object.is(value, -0)
  if (typeof value !== "object" || types.isProxy(value) || seen.has(value)) return false
  seen.add(value)
  const array = Array.isArray(value)
  if (Object.getPrototypeOf(value) !== (array ? Array.prototype : Object.prototype) || "toJSON" in value) return false
  let index = 0
  for (const key of Reflect.ownKeys(value)) {
    if (array && key === "length") continue
    if (typeof key !== "string" || (array && key !== String(index++))) return false
    const field = Object.getOwnPropertyDescriptor(value, key)
    if (!field?.enumerable || !("value" in field) || !plainJson(field.value, seen)) return false
  }
  return !array || index === value.length
}

/** An engine-local, bounded index of weak immutable prefixes. */
export function createPrefixPool() {
  type Prefix = { system: string; tools: ToolSpec[] }
  const index = new Map<string, WeakRef<Prefix>>()
  // Keep the wrapper alive only while a provider still holds its tools.
  const owners = new WeakMap<ToolSpec[], Prefix>()
  function freeze(value: unknown): void {
    if (!value || typeof value !== "object") return
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return {
    intern(system: string, tools: ToolSpec[]) {
      let json: string
      try {
        if (!plainJson(tools)) return { system, tools }
        json = JSON.stringify([system, tools])
      } catch { return { system, tools } }
      let hash = 2166136261
      for (let i = 0; i < json.length; i++) hash = Math.imul(hash ^ json.charCodeAt(i), 16777619)
      const key = `${hash >>> 0}:${json.length}`
      const hit = index.get(key)?.deref()
      if (hit && JSON.stringify([hit.system, hit.tools]) === json) return hit
      const [, copy]: [string, ToolSpec[]] = JSON.parse(json)
      freeze(copy)
      const prefix = Object.freeze({ system, tools: copy })
      owners.set(copy, prefix)
      if (!index.has(key) && index.size >= 256) index.delete(index.keys().next().value!)
      index.set(key, new WeakRef(prefix))
      return prefix
    },
  }
}
