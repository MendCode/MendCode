import { types } from "node:util"
import type { ToolSpec } from "./provider"

/** Preparation has no reliable size estimate without revisiting history, so callers reserve all 16 MiB. */
export function createSerializationGate(budget = 16 * 1024 * 1024) {
  if (!Number.isSafeInteger(budget) || budget <= 0) throw new RangeError("Invalid serialization budget")
  let used = 0
  type Waiter = { weight: number; signal: AbortSignal; resolve: (release: () => void) => void; reject: (error: Error) => void; abort: () => void }
  const queue: Waiter[] = []
  const aborted = () => new DOMException("The operation was aborted", "AbortError")
  function grant() {
    while (queue.length && used + queue[0]!.weight <= budget) {
      const waiter = queue.shift()!
      waiter.signal.removeEventListener("abort", waiter.abort)
      used += waiter.weight
      let released = false
      waiter.resolve(() => {
        if (released) return
        released = true
        used -= waiter.weight
        grant()
      })
    }
  }
  return {
    tryPrepare<T>(signal: AbortSignal, prepare: () => T) {
      if (used || queue.length) return undefined
      signal.throwIfAborted()
      used = budget
      try { return { value: prepare() } }
      finally { used = 0; grant() }
    },
    acquire(signal: AbortSignal, bytes = budget): Promise<() => void> {
      if (signal.aborted) return Promise.reject(aborted())
      if (!Number.isSafeInteger(bytes) || bytes <= 0) return Promise.reject(new RangeError("Invalid reservation"))
      return new Promise((resolve, reject) => {
        const waiter: Waiter = {
          weight: Math.min(bytes, budget), signal, resolve, reject,
          abort: () => {
            const index = queue.indexOf(waiter)
            if (index < 0) return
            queue.splice(index, 1)
            signal.removeEventListener("abort", waiter.abort)
            reject(aborted())
            grant()
          },
        }
        queue.push(waiter)
        signal.addEventListener("abort", waiter.abort, { once: true })
        grant()
      })
    },
  }
}

export const serializationGate = createSerializationGate()

/** Only synchronous preparation belongs here. Return { pending } rather than awaiting the transport. */
export async function prepareRequest<T>(signal: AbortSignal, prepare: () => T): Promise<T> {
  const release = await serializationGate.acquire(signal)
  try {
    signal.throwIfAborted()
    return prepare()
  } finally { release() }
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
