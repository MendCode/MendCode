import type { BigIntStats } from "node:fs"
import type { FileHandle } from "node:fs/promises"
import type { createBlobFiles } from "@mendcode/store"

export interface ClaudeColdOptions {
  projectsDir?: string
  coldDir: string
  externalId: string
  privacy?: Parameters<typeof createBlobFiles>[1]
  /** Recheck scheduler eligibility immediately before retiring originals. */
  stillCold?: () => boolean | Promise<boolean>
  /** Keep the recovery marker until the daemon has indexed the published file. */
  indexed?: (sizes: { before: number; after: number; logs: { project: string; mtime: number }[] }) => Promise<boolean>
  cutoff?: number
  sweepTemps?: boolean
  signal?: AbortSignal
}

type Entry = { name: string; size: number; mode: number; mtime: number; sha256: string }
const busy = new Set<string>()
const block = 256 * 1024
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(`[COLD]: ${message}`)
}

export async function packClaudeSession(options: ClaudeColdOptions) {
  return (await run(options, false))?.packed
}

export async function restoreClaudeSession(options: ClaudeColdOptions) {
  return (await run(options, true))?.restored ?? false
}

export async function claudeRestoreBytes(options: ClaudeColdOptions) {
  return (await run(options, true, true))?.bytes ?? 0
}

async function run(options: ClaudeColdOptions, restore: boolean, measure = false): Promise<{
  packed?: { before: number; after: number; logs: { project: string; mtime: number }[] }; restored?: boolean; bytes?: number
} | undefined> {
  const { externalId: id, privacy } = options
  check(/^[a-zA-Z0-9_-]{1,160}$/.test(id), "invalid Claude session id")
  check(!busy.has(id), "Claude session storage busy")
  busy.add(id)
  let lock: { release(): void } | undefined
  try {
    const fs = await import("node:fs/promises")
    const path = await import("node:path")
    const { constants: flags } = await import("node:fs")
    const { randomUUID, createHash } = await import("node:crypto")
    const root = path.resolve(options.projectsDir ?? path.join(process.env.CLAUDE_CONFIG_DIR?.trim() || path.join((await import("node:os")).homedir(), ".claude"), "projects"))
    // The data directory is MendCode's own and may be a link (the old ~/.mendcode-v2). What is inside it is still checked.
    const data = path.dirname(path.resolve(options.coldDir))
    const cold = path.join(await fs.realpath(data).catch(() => data), path.basename(options.coldDir))
    const target = path.join(cold, `${id}.mzc`)
    const pending = `${target}.pending`
    const signal = options.signal
    const sealed = privacy?.enabled() ?? false
    const eligible = async () => !signal?.aborted && (privacy?.enabled() ?? false) === sealed && (await options.stillCold?.() ?? true) && !signal?.aborted
    const hash = () => createHash("sha256")
    async function stat(file: string) {
      try { return await fs.lstat(file, { bigint: true }) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error }
    }
    async function syncDir(dir: string) {
      const handle = await fs.open(dir, flags.O_RDONLY | flags.O_DIRECTORY | flags.O_NOFOLLOW)
      try { await handle.sync() } finally { await handle.close() }
    }
    async function directory(dir: string, make: boolean) {
      let current = path.parse(dir).root
      for (const part of dir.slice(current.length).split(path.sep)) {
        current = path.join(current, part)
        let info = await stat(current)
        // Standard Darwin aliases, not project-controlled links.
        if (process.platform === "darwin" && ["/var", "/tmp", "/etc"].includes(current) && info?.isSymbolicLink() && await fs.realpath(current) === `/private${current}`) continue
        if (!info && !make) return false
        if (!info) {
          await fs.mkdir(current, { mode: 0o700 })
          await syncDir(path.dirname(current))
          info = await stat(current)
        }
        check(info?.isDirectory(), "unsafe directory or symbolic link")
      }
      return true
    }
    function regular(s: BigIntStats | undefined): asserts s is BigIntStats {
      check(s?.isFile() && s.nlink === 1n && s.size <= BigInt(Number.MAX_SAFE_INTEGER), "unsafe file or link")
    }
    function same(a: BigIntStats, b: BigIntStats | undefined) {
      return b && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs
    }
    function location(name: string) {
      const parts = name.split("/")
      check(parts.every(p => p && p !== "." && p !== ".." && !/[\\:\0\ufffd]/.test(p)) &&
        ((parts.length === 2 && parts[1] === `${id}.jsonl`) || (parts.length >= 3 && parts[1] === id)), "invalid archive path")
      return path.join(root, ...parts)
    }
    if (!await directory(cold, !restore)) return
    // A killed daemon loses its in-memory reservations before its child necessarily exits.
    const lockPath = `${target}.lock`
    if (restore && !measure && !options.sweepTemps && !await stat(target) && !await stat(pending) && !await stat(lockPath)) return
    const { acquireWriterLock } = await import("../../../store/src/writer-lock")
    lock = acquireWriterLock(lockPath)
    let existing = await stat(target)
    const interrupted = await stat(pending)
    if (interrupted) regular(interrupted)
    if (existing?.isFile() && existing.nlink === 2n && interrupted) {
      // Publication was cut before unlink(temp). No original is moved until that unlink
      // and directory sync finish. Verify the exact twin, not just a pattern match.
      const handle = await fs.open(target, flags.O_RDONLY | flags.O_NOFOLLOW)
      const header = Buffer.alloc(41)
      try { check((await handle.read(header, 0, 41, 0)).bytesRead === 41, "short publication header") }
      finally { await handle.close() }
      check(/^MZC1[01][a-f0-9-]{36}$/.test(header.toString()), "invalid publication header")
      const twin = path.join(cold, `.${id}-${header.subarray(5).toString()}.tmp`)
      check(same(existing, await stat(twin)), "unexpected archive link; both retained")
      if (measure) return { bytes: 0 }
      await fs.unlink(twin)
      await syncDir(cold)
      existing = await stat(target)
    }
    if (existing) regular(existing)
    // No source moves before the temporary is unlinked and the directory synced.
    // A one-link temporary is never authoritative. Reject unrelated files and links.
    if (restore && !measure && options.sweepTemps) {
      const prefix = `.${id}-`
      for (const name of await fs.readdir(cold)) {
        if (!name.startsWith(prefix) || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.tmp$/.test(name.slice(prefix.length))) continue
        const stale = path.join(cold, name)
        const snapshot = await stat(stale)
        regular(snapshot)
        const handle = await fs.open(stale, flags.O_RDONLY | flags.O_NOFOLLOW)
        try {
          const header = Buffer.alloc(41)
          const { bytesRead } = await handle.read(header, 0, header.length, 0)
          check(bytesRead === 41 && /^MZC1[01]/.test(header.toString()) && header.subarray(5).toString() === name.slice(prefix.length, -4), "unrecognized Claude temporary; inspect claude-cold before retrying")
        } finally { await handle.close() }
        check(same(snapshot, await stat(stale)), "Claude temporary changed; retained")
        await fs.unlink(stale)
        await syncDir(cold)
      }
    }
    if (!existing && interrupted && !measure) { await fs.unlink(pending); await syncDir(cold) }
    if (!existing && restore || existing && !restore && !interrupted) return
    if (!existing && !await directory(root, false)) return
    const z = await import("node:zlib")
    const { pipeline } = await import("node:stream/promises")
    const c = z.constants
    const readOnly = flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK
    async function* chunks(handle: FileHandle, size: number) {
      for (let pos = 0; pos < size;) {
        if (!existing && !rollingBack) signal?.throwIfAborted()
        const bytes = Buffer.allocUnsafe(Math.min(block, size - pos))
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, pos)
        check(bytesRead, "short read")
        pos += bytesRead
        yield bytes.subarray(0, bytesRead)
      }
    }
    async function digest(file: string, snapshot: BigIntStats, length = Number(snapshot.size)) {
      const handle = await fs.open(file, readOnly)
      try {
        const h = hash()
        for await (const bytes of chunks(handle, length)) h.update(bytes)
        check(same(snapshot, await handle.stat({ bigint: true })), "file changed during verification")
        return h.digest("hex")
      } finally { await handle.close() }
    }
    async function write(handle: FileHandle, bytes: Buffer) {
      for (let at = 0; at < bytes.length;) {
        const { bytesWritten } = await handle.write(bytes, at, bytes.length - at, null)
        check(bytesWritten, "short write")
        at += bytesWritten
      }
    }
    async function collect() {
      const files = new Map<string, BigIntStats>()
      async function visit(name: string, depth: number) {
        signal?.throwIfAborted()
        const file = path.join(root, name)
        const info = await stat(file)
        if (!info && !depth) return
        if (info?.isDirectory() && (depth || name.endsWith(`/${id}`))) {
          check(depth < 128, "excessive directory depth")
          for (const child of await fs.readdir(file)) await visit(`${name}/${child}`, depth + 1)
        } else {
          location(name)
          regular(info)
          check((info.mode & 0o7000n) === 0n, "unsupported Claude file mode; originals retained")
          check(files.size < 32768, "too many files to pack safely; originals retained")
          files.set(name, info)
        }
      }
      for (const project of await fs.readdir(root, { withFileTypes: true })) {
        if (!project.isDirectory()) continue
        await visit(`${project.name}/${id}.jsonl`, 0)
        await visit(`${project.name}/${id}`, 0)
      }
      return files
    }
    // lsof returns 1 with no diagnostics for no matching open descriptors.
    // Missing utility, timeout or an incomplete scan must never permit eviction.
    async function closed(names: string[], resolveFile = location) {
      const { execFile } = await import("node:child_process")
      for (let i = 0; i < names.length; i += 64) {
        const args = ["-nP", "-Ff", "--", ...names.slice(i, i + 64).map(resolveFile)]
        await new Promise<void>((resolve, reject) => {
          execFile(process.platform === "darwin" ? "/usr/sbin/lsof" : "lsof", args, { timeout: 15000, ...(signal ? { signal } : {}) }, (error, stdout, stderr) => {
            if (error?.code === 1 && !stdout && !stderr) resolve()
            else reject(new Error("[COLD]: open Claude file or incomplete open-file check"))
          })
        })
      }
    }

    // MZC1: magic, privacy byte, archive nonce, then length-prefixed records.
    // Per file: metadata, zstd chunks, empty delimiter, SHA-256. The final
    // record commits the ordered index. Bind every sealed record to its slot.
    let rollingBack = false
    let nonce: string = randomUUID()
    const aside = (name: string) => path.join(path.dirname(location(name)), `.mzc-${nonce}-${hash().update(name).digest("hex")}.aside`)
    async function encode(out: FileHandle, files: Map<string, BigIntStats>) {
      await write(out, Buffer.from(`MZC1${sealed ? 1 : 0}${nonce}`))
      let seq = 0
      async function record(data: Buffer) {
        signal?.throwIfAborted()
        const bytes = sealed ? privacy!.sealed.seal(data, `cold:${id}:${nonce}:${seq++}`) : data
        check(bytes.length <= block * 2, "oversized archive record")
        const length = Buffer.alloc(4)
        length.writeUInt32LE(bytes.length)
        await write(out, length)
        await write(out, bytes)
      }
      const index = hash().update(id)
      for (const [name, s] of files) {
        const meta = Buffer.from(JSON.stringify({ name, size: Number(s.size), mode: Number(s.mode & 0o777n), mtime: Number(s.mtimeMs), rootHash: hash().update(root).digest("hex") }))
        await record(meta)
        const h = hash()
        const handle = await fs.open(location(name), readOnly)
        try {
          check(same(s, await handle.stat({ bigint: true })), "source changed before packing")
          const compressor = z.createZstdCompress({ chunkSize: block, params: {
            [c.ZSTD_c_enableLongDistanceMatching]: 1, [c.ZSTD_c_windowLog]: 27, [c.ZSTD_c_checksumFlag]: 1,
          } })
          await pipeline(async function* () {
            for await (const bytes of chunks(handle, Number(s.size))) { h.update(bytes); yield bytes }
          }, compressor, async (source: AsyncIterable<Buffer>) => {
            for await (const bytes of source) {
              for (let i = 0; i < bytes.length; i += block) await record(bytes.subarray(i, i + block))
            }
          })
          check(same(s, await handle.stat({ bigint: true })), "source changed during packing")
        } finally { await handle.close() }
        const sha = h.digest()
        await record(Buffer.alloc(0))
        await record(sha)
        index.update(meta).update(sha)
      }
      await record(Buffer.alloc(0))
      await record(index.digest())
    }

    async function decode(file: string, install?: Entry[], recovery = false) {
      const input = await fs.open(file, readOnly)
      const entries: Entry[] = []
      const seen = new Set<string>()
      let pos = 0, seq = 0
      async function read(size: number) {
        const bytes = Buffer.allocUnsafe(size)
        for (let at = 0; at < size;) {
          const { bytesRead } = await input.read(bytes, at, size - at, pos)
          check(bytesRead, "truncated Claude archive")
          pos += bytesRead
          at += bytesRead
        }
        return bytes
      }
      try {
        const snapshot = await input.stat({ bigint: true })
        regular(snapshot)
        const header = (await read(41)).toString()
        check(/^MZC1[01][a-f0-9-]{36}$/.test(header), "invalid Claude archive")
        nonce = header.slice(5)
        const encrypted = header[4] === "1"
        check(!encrypted || privacy, "missing Claude archive key")
        check(!sealed || encrypted, "unsealed Claude archive under privacy")
        async function record() {
          if (!existing && !install) signal?.throwIfAborted()
          const size = (await read(4)).readUInt32LE()
          check(size <= block * 2, "invalid record length")
          const bytes = await read(size)
          return encrypted ? privacy!.sealed.open(bytes, `cold:${id}:${header.slice(5)}:${seq++}`, true) : bytes
        }
        const index = hash().update(id)
        for (;;) {
          const meta = await record()
          if (!meta.length) break
          const entry: Entry & { rootHash: string } = JSON.parse(meta.toString())
          check(entry.rootHash === hash().update(root).digest("hex"), "wrong Claude projects directory; set CLAUDE_CONFIG_DIR to the original home and retry")
          const { name, mode, size, mtime } = entry
          check(typeof name === "string" && !seen.has(name) && Number.isSafeInteger(size) && size >= 0 && Number.isSafeInteger(mtime) && Number.isInteger(mode) && mode >= 0 && mode <= 0o777, "invalid index entry")
          check(seen.size < 32768, "oversized Claude archive index")
          seen.add(name)
          const dest = location(name)
          const dir = path.dirname(dest)
          const temp = `${aside(name)}.restore`
          let output: FileHandle | undefined
          try {
            if (install) {
              check(install[entries.length]?.name === name, "archive index changed")
              await directory(dir, true)
              const current = await stat(dest)
              const leftover = await stat(temp)
              if (leftover) {
                check(leftover.isFile() && (leftover.nlink === 1n || (leftover.nlink === 2n && current?.ino === leftover.ino && current.dev === leftover.dev)), "unsafe restore temporary")
                await fs.unlink(temp)
                await syncDir(dir)
              }
              if (current) {
                const live = await stat(dest)
                regular(live)
                // A writer may have appended before rollback. Prove the entire archived
                // prefix is still present, even after a cut between link and unlink.
                check((Number(live.size) === size || (recovery && Number(live.size) > size)) && await digest(dest, live, size) === install[entries.length]!.sha256, "restore conflict; existing file and package retained")
              } else output = await fs.open(temp, "wx", 0o600)
            }
            let count = 0
            const h = hash()
            await pipeline(async function* () {
              for (;;) {
                const bytes = await record()
                if (!bytes.length) return
                yield bytes
              }
            }, z.createZstdDecompress({ chunkSize: block, params: { [c.ZSTD_d_windowLogMax]: 27 } }), async (source: AsyncIterable<Buffer>) => {
              for await (const bytes of source) {
                count += bytes.length
                check(count <= size, "file exceeds indexed size")
                h.update(bytes)
                if (output) await write(output, bytes)
              }
            })
            const sha = await record()
            check(count === size && sha.equals(h.digest()), "Claude file checksum mismatch")
            index.update(meta).update(sha)
            entry.sha256 = sha.toString("hex")
            if (install) check(JSON.stringify(entry) === JSON.stringify(install[entries.length]), "archive changed during restore")
            entries.push(entry)
            if (output) {
              await output.sync()
              const written = await output.stat({ bigint: true })
              check(await digest(temp, written) === entry.sha256, "restore readback failed")
              await output.chmod(mode)
              const now = new Date()
              await output.utimes(now, now)
              await output.sync()
              check(await directory(dir, false), "restore directory disappeared")
              await fs.link(temp, dest) // atomic no-replace, even if a writer just appeared
              await syncDir(dir)
            }
          } finally {
            if (output) { await output.close(); await fs.unlink(temp); await syncDir(dir) }
          }
        }
        check(entries.length && (!install || install.length === entries.length) && (await record()).equals(index.digest()) && BigInt(pos) === snapshot.size && same(snapshot, await stat(file)), "invalid or incomplete Claude archive")
        return entries
      } finally { await input.close() }
    }

    // The verified archive doubles as the journal: the nonce and relative path name every rename.
    // A link is a no-replace rollback; an interruption between link and unlink is idempotent.
    async function undoMoves(names: string[]) {
      let conflict = false
      for (const name of names) {
        const file = location(name), moved = aside(name), dir = path.dirname(file)
        if (!await directory(dir, false)) continue
        const s = await stat(moved)
        if (!s) continue
        check(s.isFile(), "unsafe retired file")
        const current = await stat(file)
        if (!current) { regular(s); await fs.link(moved, file); await syncDir(dir) }
        else if (current.ino !== s.ino || current.dev !== s.dev || s.nlink !== 2n) { conflict = true; continue }
        await fs.unlink(moved)
        await syncDir(dir)
      }
      check(!conflict, "new Claude file conflicts with retired original; both retained")
    }
    async function finishRestore(snapshot: BigIntStats, entries: Entry[], recovery: boolean) {
      if (recovery) await undoMoves(entries.map(entry => entry.name))
      for (const entry of entries) {
        const dest = location(entry.name)
        if (!await directory(path.dirname(dest), false)) continue
        const live = await stat(dest)
        if (!live) continue
        if (live.isFile() && live.nlink === 2n) {
          const twin = await stat(`${aside(entry.name)}.restore`)
          check(same(live, twin), "unexpected restore link; package retained")
        } else regular(live)
        const fits = live.size === BigInt(entry.size) || (recovery && live.size > BigInt(entry.size))
        check(fits && await digest(dest, live, entry.size) === entry.sha256, "restore conflict; existing file and package retained")
      }
      await decode(target, entries, recovery)
      const checked = new Map<string, BigIntStats>()
      for (const entry of entries) {
        const dest = location(entry.name)
        check(await directory(path.dirname(dest), false), "restored directory disappeared")
        const s = await stat(dest)
        regular(s)
        check((Number(s.size) === entry.size || (recovery && Number(s.size) > entry.size)) && await digest(dest, s, entry.size) === entry.sha256, "restored file changed; package retained")
        const handle = await fs.open(dest, readOnly)
        try { await handle.sync() } finally { await handle.close() }
        await syncDir(path.dirname(dest))
        checked.set(dest, s)
      }
      for (const [dest, s] of checked) check(same(s, await stat(dest)), "restored file changed; package retained")
      check(same(snapshot, await stat(target)), "archive replaced during restore")
      await fs.unlink(target)
      await syncDir(cold)
      if (recovery) { await fs.unlink(pending); await syncDir(cold) }
    }
    if (existing) {
      const entries = await decode(target)
      if (measure) return { bytes: entries.reduce((n, entry) => n + entry.size + 8192, 0) }
      await finishRestore(existing, entries, !!interrupted)
      return { restored: true }
    }
    const files = await collect()
    // Never retire a detached subagent tree without its main resume log.
    if (!files.size || ![...files.keys()].some(name => name.endsWith(`/${id}.jsonl`) && name.split("/").length === 2)) return
    // Also respect recent activity by Claude Code outside MendCode.
    if (options.cutoff !== undefined && [...files.values()].some(s => Number(s.mtimeMs) > options.cutoff!)) return
    const names = [...files.keys()]
    const before = [...files.values()].reduce((sum, s) => sum + Number(s.size), 0)
    await closed(names)
    const temp = path.join(cold, `.${id}-${nonce}.tmp`)
    const out = await fs.open(temp, "wx", 0o600)
    let verified: BigIntStats
    let after = 0
    let entries: Entry[] = []
    try {
      try { await encode(out, files); await out.sync() } finally { await out.close() }
      verified = await fs.lstat(temp, { bigint: true })
      after = Number(verified.size)
      if (after >= before) return
      entries = await decode(temp)
      check(entries.length === files.size, "incomplete session index")
      for (const entry of entries) {
        const s = files.get(entry.name)
        check(s && Number(s.size) === entry.size && Number(s.mode & 0o777n) === entry.mode && Number(s.mtimeMs) === entry.mtime && await digest(location(entry.name), s) === entry.sha256, "archive differs from source")
      }
      await closed(names)
      const current = await collect()
      check(current.size === files.size && names.every(name => same(files.get(name)!, current.get(name))), "session changed during packing")
      check(await eligible(), "session no longer eligible")
      check(same(verified, await stat(temp)), "verified package changed")
      const journal = await fs.open(pending, "wx", 0o600)
      try { await journal.sync() } finally { await journal.close() }
      await syncDir(cold)
      // Exclusive publication. If interrupted between links, the journal lets us remove
      // just our own second link without ever replacing a competing archive.
      await fs.link(temp, target)
    } finally { await fs.rm(temp, { force: true }) }
    await syncDir(cold)
    const committed = await stat(target)
    regular(committed)
    check(committed.ino === verified.ino && committed.dev === verified.dev && committed.size === verified.size && committed.mtimeNs === verified.mtimeNs, "published package changed")
    const logs = entries.filter(entry => entry.name.split("/").length === 2).map(entry => ({ project: entry.name.split("/")[0]!, mtime: entry.mtime }))
    const packed = { before, after, logs }
    async function unchanged(name: string, original: BigIntStats) {
      const s = await stat(aside(name))
      regular(s)
      // rename changes ctime, not the identity, mtime_ns or length.
      check(s.dev === original.dev && s.ino === original.ino && s.size === original.size && s.mtimeNs === original.mtimeNs && s.mode === original.mode && !await stat(location(name)), "Claude original changed during retirement")
    }
    try {
      for (const [name, s] of files) {
        const file = location(name), dir = path.dirname(file)
        signal?.throwIfAborted()
        check(await directory(dir, false) && same(s, await stat(file)) && !await stat(aside(name)), "Claude file changed before rename")
        await fs.rename(file, aside(name))
        await syncDir(dir)
        await unchanged(name, s)
      }
      await closed(names, aside)
      for (const entry of entries) {
        await unchanged(entry.name, files.get(entry.name)!)
        const moved = aside(entry.name), s = await stat(moved)
        regular(s)
        check(await digest(moved, s) === entry.sha256, "retired file differs from package")
      }
      check(await eligible(), "session reopened during retirement")
      await closed(names, aside)
      for (const [name, s] of files) {
        check(same(committed, await stat(target)), "Claude package changed")
        await unchanged(name, s)
        signal?.throwIfAborted()
        await fs.unlink(aside(name))
        await syncDir(path.dirname(location(name)))
      }
      check(await eligible(), "session reopened before commit")
      check((await collect()).size === 0, "Claude files appeared during retirement; package retained")
      if (options.indexed) check(await options.indexed(packed), "daemon did not confirm Claude package")
      signal?.throwIfAborted()
    } catch (error) {
      rollingBack = true
      await finishRestore(committed, entries, true)
      throw error
    }
    await fs.unlink(pending)
    await syncDir(cold)
    return { packed }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("[COLD]:")) throw error
    const code = (error as NodeJS.ErrnoException)?.code
    const detail = code === "ENOSPC" ? "disk full; free space and retry" : code ?? (lock ? "check the archive and file permissions" : "check for a running storage worker and retry")
    throw new Error(`[COLD]: Claude ${id} ${restore ? "restore" : "pack"} failed: ${detail}`, { cause: error })
  } finally { lock?.release(); busy.delete(id) }
}
