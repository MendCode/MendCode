import type { Clock, TimerHandle } from "@mendcode/kernel"
import type { LoadSample } from "./host-load"
import type { Store } from "@mendcode/store"
import type { ColdMessage, ColdReply, ColdRequest } from "./cold-storage-worker"

const HOUR = 3_600_000
const RETRY = 60_000
type Options = {
  store?: Store
  clock: Clock
  dir: string
  projectsDir: string
  coldAfterDays(): number | undefined
  busy(): boolean
  typing(): boolean
  /** Live engine, terminal, turn or queue, including anything not committed to SQLite yet. */
  held(id: string): boolean
  warn(message: string): void
  safe?(): Promise<boolean>
  run?: (request: ColdRequest, allow: (ids: string[]) => boolean) => Promise<number>
  delayMs?: number
  againMs?: number
}

export function coldHostSafe(load: LoadSample, battery?: number) {
  return (load.diskFree ?? 0) >= 5 * 1024 ** 3 && (load.heat ?? 0) === 0 && (load.cpuIdle ?? 1) >= 0.1 &&
    (load.macMemory ?? 1) === 1 && (load.memoryAvailable ?? 1) >= 0.1 &&
    (load.memoryFull ?? 0) < 10 && (battery ?? 100) > 20
}

function hostGuard(folder: string) {
  let read: (() => LoadSample) | undefined
  return async () => {
    read ??= (await import("./host-load")).createLoadReader({ folder })
    let battery: number | undefined
    if (process.platform === "darwin") {
      const { execFile } = await import("node:child_process")
      const power = await new Promise<string>((resolve, reject) => execFile("/usr/bin/pmset", ["-g", "batt"], { timeout: 3000 }, (err, out) => err ? reject(err) : resolve(out)))
      if (!power.includes("AC Power")) battery = Number(/(\d+)%/.exec(power)?.[1] ?? 0)
    }
    const load = read()
    if (process.platform === "darwin" && (load.macMemory === undefined || load.heat === undefined)) return false
    return coldHostSafe(load, battery)
  }
}

/** One outstanding compression frame. No statement or transaction spans an IPC round trip. */
async function runChild(request: ColdRequest, allow: (ids: string[]) => boolean, input: Options, watch?: (cancel: (id?: string) => void) => void): Promise<number> {
  const { spawn } = await import("node:child_process")
  const { tryPackClaude } = await import("./session-import-source")
  const { syncConfigured } = await import("./sync/config")
  const store = input.store!
  if (!allow([])) return RETRY
  const compiled = /^(\/\$bunfs\/|[A-Za-z]:[\\/]~BUN[\\/])/.test(Bun.main)
  const args = compiled ? ["__cold-storage"] : [(await import("node:path")).join(import.meta.dir, "cold-storage-worker.ts")]
  return new Promise<number>((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "json" })
    let result: number | undefined, failure: Error | undefined
    let progress: string | undefined, owner: string | undefined
    let frame: { resolve(bytes: Uint8Array): void; reject(error: Error): void } | undefined
    let text: Promise<void> | undefined, lock: Promise<unknown> | undefined
    let cancelled = false, closed = false
    let release!: () => void
    const exited = new Promise<void>(done => { release = done })
    function send(reply: ColdReply | ColdRequest) {
      if (closed || !child.connected) return
      try { child.send(reply) } catch (error) {
        failure = new Error(`[COLD]: IPC failed: ${String(error)}`)
        if (child.connected) child.disconnect()
      }
    }
    let owners: string[] = []
    let indexed: string | undefined
    const cancel = () => {
      if (cancelled || closed) return
      cancelled = true
      frame?.reject(new Error("[COLD]: cancelled"))
      frame = undefined
      send({ ok: false, cancel: true })
    }
    watch?.(id => { if (owners.length && (!id || owners.includes(id))) cancel() })
    function fail(error: unknown) {
      failure = error instanceof Error ? error : new Error(String(error))
      send({ ok: false, defer: true })
    }
    async function packText(id: string) {
      const until = performance.now() + 5000
      const isCold = (key: string) => !closed && !cancelled && allow([key]) && store.cold.asleep(key, request.cutoff)
      const sizes = await store.cold.pack(id, {
        isCold,
        allow: async () => { await new Promise<void>(done => setImmediate(done)); return performance.now() < until && isCold(id) },
        compress(raw) {
          if (closed || cancelled || !child.connected) throw new Error("[COLD]: compression worker disconnected")
          return new Promise<Uint8Array>((resolve, reject) => {
            frame = { resolve, reject }
            send({ ok: true, compress: Buffer.from(raw).toString("base64") })
          })
        },
      })
      if (sizes.rows && store.cold.asleep(id, request.cutoff)) store.cold.record("text", id, id, sizes)
      send({ ok: true })
    }
    child.on("error", error => { failure = error; if (child.connected) child.disconnect() })
    child.on("message", (data: unknown) => {
      const message = data as ColdMessage
      try {
        if (message.ready) { send(request); return }
        if (message.warning) { input.warn(message.warning); return }
        if (message.progress) { progress = message.progress; return }
        if (message.frame !== undefined) { const waiting = frame; frame = undefined; waiting?.resolve(Buffer.from(message.frame, "base64")); return }
        if (message.text) { text = packText(message.text).catch(fail); return }
        if (message.sizes && owner && !message.ids) {
          if (!message.claude || cancelled || !allow(owners) || !owners.every(id => store.cold.asleep(id, request.cutoff))) { send({ ok: false }); return }
          store.cold.record("claude", message.claude, owner, message.sizes)
          indexed = message.claude
          send({ ok: true })
          return
        }
        if (message.ids) {
          const ids = message.ids
          owners = ids
          owner = ids[0]
          const ok = !cancelled && allow(ids) && ids.every(id => store.cold.asleep(id, request.cutoff)) &&
            (!message.image || (!store.cold.syncActive() && !syncConfigured(request.dir) && !store.cold.recentlyUsed(message.image)))
          if (message.commit && message.image && message.sizes && owner) {
            if (!ok) { send({ ok: false }); return }
            store.cold.record("image", message.image, owner, message.sizes)
            const retired = store.cold.retirePack(message.image, message.commit)
            if (!retired) store.cold.forget("image", message.image)
            send({ ok: retired })
          } else if (ok && message.claude) {
            lock = tryPackClaude(message.claude, async signal => {
              signal.addEventListener("abort", cancel, { once: true })
              send({ ok: true })
              await exited
              signal.removeEventListener("abort", cancel)
              return true
            }).then(acquired => { if (!acquired) send({ ok: false }) }, fail)
          } else send({ ok, defer: !ok && !allow([]) })
        } else {
          if (message.error !== undefined) failure = new Error(message.error)
          else result = message.delay
          send({ ok: true, received: true })
        }
      } catch (error) { fail(error) }
    })
    child.once("close", async code => {
      closed = true
      frame?.reject(new Error("[COLD]: worker exited"))
      try {
        await text
        if (indexed) {
          const { stat } = await import("node:fs/promises")
          const { join } = await import("node:path")
          await stat(join(request.dir, "claude-cold", `${indexed}.mzc`)).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error
            store.cold.forget("claude", indexed!)
          })
        }
        // Do not invalidate the read-only child's data_version during its file checks.
        if (progress && !store.cold.unavailable()) store.cold.checkpoint(progress)
      } catch (error) { failure = new Error(String(error)) }
      finally { release() }
      await lock
      if (cancelled && code === 0) resolve(RETRY)
      else if (failure || code !== 0 || result === undefined) reject(failure ?? new Error(`[COLD]: worker exited (${code})`))
      else resolve(result)
    })
  })
}

export function createColdStorage(input: Options) {
  const safe = input.safe ?? hostGuard(input.dir)
  const delay = input.delayMs ?? RETRY
  let timer: TimerHandle | undefined, running: Promise<void> | undefined
  let stopped = false
  let checkRecovery = true
  let lastRecovery = ""
  let cancel: ((id?: string) => void) | undefined
  const idle = () => !stopped && !input.typing() && !input.busy()
  async function step() {
    const days = input.coldAfterDays() ?? 0
    if (days <= 0) return delay
    if (input.typing()) return 200
    if (!idle() || !Number.isFinite(days)) return delay
    const recovering = checkRecovery && !!input.projectsDir && !input.run
    if (!recovering && (!(days > 0) || !await safe() || !idle())) return delay
    const now = input.clock.now()
    const request: ColdRequest = { dir: input.dir, projectsDir: input.projectsDir, now, cutoff: now - days * 24 * HOUR, images: true }
    const allow = (ids: string[]) => idle() && (input.coldAfterDays() ?? 0) === days && ids.every(id => !input.held(id))
    if (input.run) return (await input.run(request, allow)) || (input.againMs ?? 5000)
    if (!input.store) throw new Error("[COLD]: missing writer store")
    const { syncConfigured } = await import("./sync/config")
    request.images = !input.store.cold.syncActive() && !syncConfigured(input.dir)
    const saved = input.store.meta.get("cold.progress.v1")
    if (saved) request.progress = saved
    if (recovering) {
      const { readdir } = await import("node:fs/promises")
      const { join } = await import("node:path")
      const files = await readdir(join(input.dir, "claude-cold")).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return [] as string[]; throw error })
      const pending = files.filter(name => /^[\w-]{1,160}\.mzc\.pending$/.test(name)).sort().find(name => name > lastRecovery)
      if (pending) {
        lastRecovery = pending
        const { tryPackClaude } = await import("./session-import-source")
        const recovery = pending.slice(0, -".mzc.pending".length)
        await tryPackClaude(recovery, async () => {
          const wait = await runChild({ ...request, recovery }, allow, input)
          if (!wait) input.store!.cold.forget("claude", recovery)
        })
        return delay
      }
      lastRecovery = ""
      // One pass over the journals: one that cannot be recovered waits for the next sweep and does not stop the packing.
      checkRecovery = false
      if (!(days > 0) || !await safe() || !idle()) return delay
    }
    try {
      const wait = await runChild(request, allow, input, stop => { cancel = stop })
      // A finished sweep (the next one is a day away) gives the failed journals one more try when it wakes.
      if (wait === RETRY || wait >= 24 * HOUR) checkRecovery = true
      return wait || (input.againMs ?? 5000)
    } catch (error) { checkRecovery = true; throw error }
    finally { cancel = undefined }
  }
  function arm(ms: number) {
    if (stopped || timer || (input.coldAfterDays() ?? 0) <= 0) return
    timer = input.clock.setTimer(ms, () => {
      timer = undefined
      if (stopped) return
      running = step().then(ms => { running = undefined; arm(ms) }, error => {
        running = undefined
        input.warn(`[COLD]: ${error instanceof Error ? error.message : String(error)}`)
        arm(delay)
      })
    })
  }
  arm(delay)
  return {
    configure() {
      if ((input.coldAfterDays() ?? 0) === 0) {
        timer?.cancel()
        timer = undefined
        cancel?.()
      } else if (running === undefined) arm(delay)
    },
    get active() { return !!running && !timer },
    opened(id: string) { cancel?.(id) },
    /** Drain an already approved atomic operation; never kill a writer halfway through replacement. */
    async dispose() { stopped = true; timer?.cancel(); timer = undefined; cancel?.(); await running },
  }
}
