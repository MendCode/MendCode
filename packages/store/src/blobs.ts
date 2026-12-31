import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { cleanPrivateTemp, isSealedFile, privateTempTarget, type createSealedFiles } from "./sealed-file"
import path from "node:path"
import type { BlobRef } from "@mendcode/protocol"

const entry = /^([a-f0-9]{64})(?:\.mzi(?:\.info)?)?$/
const hash = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex")
// Bun resolves this literal in compiled builds too. No codec initialization on the hot path.
const codec = (): typeof import("./image-pack") => require("./image-pack")
const quietMs = 60 * 60 * 1000
const MAX_IMAGE = 64 * 1024 * 1024
function fingerprint(file: string) {
  const s = lstatSync(file, { bigint: true })
  if (!s.isFile() || s.nlink !== 1n) throw new Error("[STORE]: unsafe blob file")
  return `${s.dev}:${s.ino}:${s.size}:${s.ctimeNs}:${s.mtimeNs}`
}
export type PackCommit = { source: string; image: string; receipt: string }

function syncFile(file: string) {
  const fd = openSync(file, "r")
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

function publish(file: string, bytes: Uint8Array, check?: (disk: Buffer) => void) {
  const temp = `${file}.${crypto.randomUUID()}.tmp`
  try {
    writeFileSync(temp, bytes, { mode: 0o600, flag: "wx" })
    syncFile(temp)
    const disk = readFileSync(temp)
    if (!disk.equals(bytes)) throw new Error("[STORE]: blob write verification failed")
    check?.(disk)
    renameSync(temp, file)
    syncFile(path.dirname(file))
  } finally { rmSync(temp, { force: true }) }
}

// lsof returns 1 with no diagnostics for an unmatched file. Fail closed on unsupported hosts.
function idle(file: string) {
  const result = Bun.spawnSync([process.platform === "darwin" ? "/usr/sbin/lsof" : "lsof", "-nP", "-Ff", "--", path.resolve(file)], { stdout: "pipe", stderr: "pipe", timeout: 3000 })
  if (result.stderr.length || result.exitCode !== 1 && !result.stdout.length) throw new Error("[STORE]: cannot check open descriptors")
  return result.exitCode === 1 && !result.stdout.length
}

/** Content-addressed files: the same bytes are stored once no matter how often they are attached (P11, A9). */
export function createBlobFiles(root: string, privacy?: { enabled(): boolean; sealed: ReturnType<typeof createSealedFiles>; warn?(message: string): void; beforeConvert?(): void; materialized?(sha: string, originalBytes?: number): void }) {
  mkdirSync(root, { recursive: true })
  const pathOf = (name: string) => {
    if (!entry.test(name) && !/^[a-f0-9]{64}[.a-z0-9-]+\.tmp$/.test(name)) throw new Error("[STORE]: invalid blob name")
    return path.join(root, name.slice(0, 2), name)
  }
  const unreadable = new Map<string, unknown>()
  const pending = new Set<string>()
  const recent = new Map<string, number>()
  function touch(sha: string) {
    const now = Date.now()
    for (const [key, time] of recent) {
      if (now - time < quietMs) break
      recent.delete(key)
    }
    recent.delete(sha)
    recent.set(sha, now)
  }
  const warn = (message: string) => (privacy?.warn ?? console.warn)(`[STORE]: ${message}`)
  const encode = (bytes: Uint8Array, name: string) => privacy?.enabled() ? privacy.sealed.seal(bytes, `blob:${name}`) : bytes
  // The receipt is published before either representation can replace the other. It binds
  // both byte streams to the immutable BlobRef, even after a second pack of a restored PNG.
  function parseInfo(bytes: Buffer, sha: string) {
    const parts = /^([a-f0-9]{64}):(\d+):([a-f0-9]{64}):(\d+):([a-f0-9]{64}):([a-f0-9]{64})$/.exec(bytes.toString("ascii"))
    if (!parts || parts[1] !== sha || hash(bytes.subarray(0, -65)) !== parts[6]) throw new Error("[STORE]: damaged blob receipt")
    return { originalBytes: Number(parts[2]), restored: parts[3]!, bytes: Number(parts[4]), packed: parts[5]! }
  }
  function info(sha: string) { return parseInfo(load(`${sha}.mzi.info`), sha) }
  function receiptOf(sha: string, originalBytes: number, restored: Uint8Array, packed: string) {
    const body = `${sha}:${originalBytes}:${hash(restored)}:${restored.length}:${packed}`
    return encode(Buffer.from(`${body}:${hash(Buffer.from(body))}`), `${sha}.mzi.info`)
  }
  function validate(bytes: Buffer, name: string) {
    const sha = name.slice(0, 64)
    if (name.endsWith(".info")) { parseInfo(bytes, sha); return }
    const digest = hash(bytes)
    if (name === sha && digest === sha) return
    if (existsSync(pathOf(`${sha}.mzi.info`))) {
      const record = info(sha)
      if (name === sha ? digest === record.restored && bytes.length === record.bytes : digest === record.packed) return
    }
    throw new Error("[STORE]: blob authentication failed; damaged content")
  }
  function decode(bytes: Buffer, name: string, ordinaryRead = false): Buffer {
    let content = bytes
    if (privacy?.sealed.encrypted(bytes)) {
      try { content = privacy.sealed.open(bytes, `blob:${name}`, true) }
      catch (error) {
        // An ordinary user file may itself start with MENDENC1.
        if (hash(bytes) === name) return bytes
        throw error
      }
    }
    if (!ordinaryRead || (privacy?.enabled() && content === bytes) || existsSync(pathOf(`${name}.mzi.info`))) validate(content, name)
    return content
  }
  function load(name: string): Buffer {
    const file = pathOf(name)
    if (unreadable.has(file)) throw unreadable.get(file)
    if (name.endsWith(".mzi") || name.endsWith(".info")) {
      const stat = lstatSync(file)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > (name.endsWith(".info") ? 1024 : MAX_IMAGE + 36)) throw new Error("[STORE]: unsafe image package")
    }
    return decode(readFileSync(file), name)
  }
  // `load` already matched the package to its receipt. The PNG rebuilt from it is not compared byte for byte: another zlib (a new
  // runtime, another machine) encodes the same pixels differently, and the original is no longer there to fall back to.
  const view = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  function unpack(packed: Buffer) { return view(codec().unpackImage(packed)) }
  function originalBytes(sha: string) {
    if (!/^[a-f0-9]{64}$/.test(sha) || !existsSync(pathOf(`${sha}.mzi.info`))) return undefined
    return info(sha).originalBytes
  }
  function has(sha: string) { return /^[a-f0-9]{64}$/.test(sha) && (existsSync(pathOf(sha)) || existsSync(pathOf(`${sha}.mzi`))) }
  function plain(sha: string) {
    if (!/^[a-f0-9]{64}$/.test(sha)) throw new Error("[STORE]: invalid blob hash")
    touch(sha)
    const file = pathOf(sha)
    if (existsSync(file)) {
      if (unreadable.has(file)) throw unreadable.get(file)
      try { return decode(readFileSync(file), sha, true) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error }
    }
  }
  function read(sha: string): Buffer {
    return plain(sha) ?? unpack(load(`${sha}.mzi`))
  }
  async function readAsync(sha: string, decodeImage?: (bytes: Uint8Array) => Promise<Uint8Array>): Promise<Buffer> {
    if (!decodeImage) return read(sha)
    const original = plain(sha)
    if (original) return original
    const bytes = await decodeImage(load(`${sha}.mzi`))
    return plain(sha) ?? view(bytes)
  }
  function materialize(sha: string, finishInterrupted = false) {
    if (!/^[a-f0-9]{64}$/.test(sha)) throw new Error("[STORE]: invalid blob hash")
    touch(sha)
    const file = pathOf(sha), packed = `${file}.mzi`
    if (!existsSync(packed)) return file
    try {
      if (existsSync(file)) {
        const original = load(sha)
        if (!finishInterrupted) return file
        if (hash(original) !== sha && hash(original) !== info(sha).restored && !unpack(load(`${sha}.mzi`)).equals(original)) throw new Error("[STORE]: conflicting image copies")
        syncFile(file)
        syncFile(path.dirname(file))
      } else {
        const bytes = read(sha)
        const record = info(sha)
        // The receipt names the bytes about to become the normal file, before they do.
        if (hash(bytes) !== record.restored) publish(`${packed}.info`, receiptOf(sha, record.originalBytes, bytes, record.packed), (disk) => { decode(disk, `${sha}.mzi.info`) })
        publish(file, encode(bytes, sha), (disk) => { decode(disk, sha) })
      }
      rmSync(packed)
      syncFile(path.dirname(file))
      privacy?.materialized?.(sha)
    } catch (error) {
      warn(`cannot materialize ${sha}: ${String(error)}`)
      throw error
    }
    return file
  }
  const syncing = () => existsSync(path.join(root, "..", "sync.json")) || existsSync(path.join(root, "..", "sync-hub.json"))
  // Only the writer retires a blob. No yield between comparing the verified files
  // and unlinking: paste, materialization and GC run on this same thread.
  function retirePack(sha: string, commit: PackCommit) {
    const file = pathOf(sha)
    if (syncing() || Date.now() - (recent.get(sha) ?? 0) < quietMs || fingerprint(file) !== commit.source ||
      fingerprint(`${file}.mzi.info`) !== commit.receipt || fingerprint(`${file}.mzi`) !== commit.image) return false
    rmSync(file)
    return true // A cut before the next directory sync can only leave both copies.
  }
  function preparePack(sha: string) {
    if (syncing()) return
    if (!/^[a-f0-9]{64}$/.test(sha) || Date.now() - (recent.get(sha) ?? 0) < quietMs) return
    const file = pathOf(sha), packed = `${file}.mzi`, receipt = `${packed}.info`
    try {
      if (!existsSync(file) || !lstatSync(root).isDirectory() || !lstatSync(path.dirname(file)).isDirectory()) return
      const stat = lstatSync(file)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_IMAGE + 36 || Math.max(stat.atimeMs, stat.mtimeMs) > Date.now() - quietMs || !idle(file)) return
      const source = fingerprint(file)
      const bytes = load(sha)
      const snapshot = lstatSync(file)
      const unchanged = () => {
        const now = lstatSync(file)
        return now.ino === stat.ino && now.nlink === 1 && now.ctimeMs === stat.ctimeMs && now.atimeMs === snapshot.atimeMs && idle(file) &&
          !syncing()
      }
      const prior = existsSync(receipt) ? info(sha) : undefined
      const commit = (): PackCommit => ({ source, image: fingerprint(packed), receipt: fingerprint(receipt) })
      if (existsSync(packed)) {
        // Interrupted after publishing the second copy: never discard an unverified first copy.
        const copies = commit()
        const restored = unpack(load(`${sha}.mzi`))
        const after = lstatSync(packed).size + lstatSync(receipt).size
        if (restored.length > bytes.length || (!restored.equals(bytes) && hash(bytes) !== sha) || after >= stat.size) return
        return (stillCold: () => boolean) => {
          if (!unchanged() || !stillCold()) return
          syncFile(path.dirname(file))
          return { before: stat.size, after, commit: copies }
        }
      }
      const image = codec().packImage(bytes)
      if (!image) return
      const restored = codec().unpackImage(image)
      const metadata = receiptOf(sha, prior?.originalBytes ?? bytes.length, view(restored), hash(image))
      const output = encode(image, `${sha}.mzi`)
      const before = stat.size + (prior ? lstatSync(receipt).size : 0), after = output.length + metadata.length
      if (after > before * 0.9) return
      // A repack may not invalidate the receipt for the still-live plain file.
      if (hash(bytes) !== sha && !bytes.equals(restored)) return
      return (stillCold: () => boolean) => {
        if (!unchanged() || !stillCold()) return
        publish(receipt, metadata, (disk) => { decode(disk, `${sha}.mzi.info`) })
        publish(packed, output, (disk) => { unpack(decode(disk, `${sha}.mzi`)) })
        const copies = commit()
        if (!unchanged() || !stillCold()) return
        return { before, after, commit: copies }
      }
    } catch (error) { warn(`cannot pack ${sha}: ${String(error)}`); return }
  }

  return {
    pathOf: materialize,
    matchesPath: (sha: string, file: string) => path.resolve(file) === path.resolve(pathOf(sha)),
    has, preparePack, retirePack, materialize, read, readAsync, originalBytes,
    recentlyUsed: (sha: string) => Date.now() - (recent.get(sha) ?? 0) < quietMs,
    pack(sha: string, stillCold = () => true) {
      try {
        const result = preparePack(sha)?.(stillCold)
        if (!result || !retirePack(sha, result.commit)) return
        syncFile(path.dirname(pathOf(sha)))
        return { before: result.before, after: result.after }
      }
      catch (error) { warn(`cannot pack ${sha}: ${String(error)}`); return }
    },
    stored(sha: string, expected: number, strict = false) {
      if (!has(sha)) return false
      try {
        const bytes = strict ? plain(sha) : read(sha)
        if (bytes && hash(bytes) === sha) return bytes.length === expected
        // If the repacked PNG is byte-identical the receipt can prove that, but
        // otherwise there is no need to inflate an image just to refuse transfer.
        if (!bytes && info(sha).restored === sha) {
          const restored = read(sha)
          return restored.length === expected && hash(restored) === sha
        }
        if (!strict) return info(sha).originalBytes === expected
        warn(`image ${sha.slice(0, 12)} omitted from sync: original SHA unavailable`)
      } catch (error) { warn(`cannot verify ${sha}: ${String(error)}`) }
      return false
    },
    readSize(sha: string, original: number) {
      if (!existsSync(pathOf(`${sha}.mzi.info`))) return original
      if (!existsSync(pathOf(sha))) return info(sha).bytes
      return read(sha).length
    },
    unreadable,
    pending,
    convert(opening = false, selected?: string[]) {
      if (!privacy || !lstatSync(root).isDirectory()) return
      pending.clear()
      unreadable.clear()
      for (const dir of readdirSync(root, { withFileTypes: true })) {
        if (!/^[a-f0-9]{2}$/.test(dir.name) || !dir.isDirectory()) continue
        for (const name of readdirSync(path.join(root, dir.name))) {
          const tempTarget = privateTempTarget(name)
          if (!selected && tempTarget && entry.test(tempTarget) && tempTarget.startsWith(dir.name)) {
            cleanPrivateTemp(path.join(root, dir.name, name), (file) => { decode(readFileSync(file), tempTarget) })
            continue
          }
          if (!entry.test(name) || !name.startsWith(dir.name)) continue
          if (selected && !selected.includes(name)) continue
          const file = pathOf(name)
          let bytes: Buffer, content: Buffer, sealed: boolean
          try {
            const stat = lstatSync(file)
            if (!stat.isFile() || stat.nlink !== 1) continue
            if (opening && isSealedFile(file) === privacy.enabled()) continue
            pending.add(file)
            if ((name.endsWith(".info") && stat.size > 1024) || (name.endsWith(".mzi") && stat.size > MAX_IMAGE + 36)) throw new Error("[STORE]: unsafe image package")
            bytes = readFileSync(file)
            content = decode(bytes, name)
            sealed = content !== bytes
          } catch (error) {
            pending.add(file)
            unreadable.set(file, error)
            privacy.warn?.(`[PRIVACY]: unreadable ${JSON.stringify(file)}`)
            continue
          }
          try {
            if (sealed !== privacy.enabled()) {
              privacy.beforeConvert?.()
              publish(file, encode(content, name), (disk) => { decode(disk, name) })
            }
          } catch {
            privacy.warn?.(`[PRIVACY]: conversion incomplete ${JSON.stringify(file)}`)
            continue
          }
          pending.delete(file)
        }
      }
    },
    /**
     * The opening header check of `convert(true)` without blocking the process: one shard directory per turn of the event loop,
     * nothing read past a header, nothing written. True at the first entry the opening conversion would act on (a temporary, a
     * header that does not match `encrypted()`, a file it cannot read), so the caller runs that conversion; false when `stop()` says so.
     */
    async needsOpeningConversion(stop: () => boolean): Promise<boolean> {
      if (!privacy || !existsSync(root) || !lstatSync(root).isDirectory()) return false
      for (const dir of readdirSync(root, { withFileTypes: true })) {
        if (!/^[a-f0-9]{2}$/.test(dir.name) || !dir.isDirectory()) continue
        await new Promise((resolve) => setImmediate(resolve))
        if (stop()) return false
        let names: string[]
        try { names = readdirSync(path.join(root, dir.name)) } catch { return true }
        for (const name of names) {
          const tempTarget = privateTempTarget(name)
          if (tempTarget && entry.test(tempTarget) && tempTarget.startsWith(dir.name)) return true
          if (!entry.test(name) || !name.startsWith(dir.name)) continue
          const file = path.join(root, dir.name, name)
          try {
            const stat = lstatSync(file)
            if (!stat.isFile() || stat.nlink !== 1) continue
            if (isSealedFile(file) !== privacy.enabled()) return true
          } catch { return true }
        }
      }
      return false
    },
    write(bytes: Uint8Array, mime: string): BlobRef {
      const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex")
      const target = pathOf(sha256)
      // A peer (or a fresh paste) can supply the actual historical bytes again.
      if (existsSync(`${target}.mzi.info`) || existsSync(`${target}.mzi`)) {
        publish(target, encode(bytes, sha256), disk => { decode(disk, sha256) })
        privacy?.materialized?.(sha256, bytes.byteLength)
        rmSync(`${target}.mzi`, { force: true })
        rmSync(`${target}.mzi.info`, { force: true })
        syncFile(path.dirname(target))
        unreadable.delete(target)
        unreadable.delete(`${target}.mzi`)
        unreadable.delete(`${target}.mzi.info`)
      } else if (!has(sha256)) {
        mkdirSync(path.dirname(target), { recursive: true })
        publish(target, encode(bytes, sha256))
      }
      return { sha256, bytes: bytes.byteLength, mime }
    },
    remove(sha256: string) {
      recent.delete(sha256)
      let freed = 0
      const target = pathOf(sha256)
      for (const file of sha256.endsWith(".tmp") ? [target] : [target, `${target}.mzi`, `${target}.mzi.info`]) {
        const stat = lstatSync(file, { throwIfNoEntry: false })
        if (!stat?.isFile()) continue
        rmSync(file)
        freed += stat.size
      }
      if (freed && !sha256.endsWith(".tmp")) privacy?.materialized?.(sha256)
      return freed
    },
    /** Every file in the store (including partial `.tmp` writes) with size and mtime; `shard` reads one two-letter folder alone. */
    scan(shard?: string) {
      const files = new Map<string, { name: string; bytes: number; mtimeMs: number }>()
      // Only the two-letter shard directories hold blobs; a stray file next to them (.DS_Store) is not a shard, and an entry that vanishes mid-scan is skipped.
      for (const dir of readdirSync(root, { withFileTypes: true })) {
        if (!dir.isDirectory() || !/^[a-f0-9]{2}$/.test(dir.name) || shard !== undefined && dir.name !== shard) continue
        const full = path.join(root, dir.name)
        let names: string[]
        try { names = readdirSync(full) } catch { continue }
        for (const file of names) {
          try {
            const name = entry.exec(file)?.[1] ?? (/^[a-f0-9]{64}[.a-z0-9-]+\.tmp$/.test(file) ? file : undefined)
            if (!name || !name.startsWith(dir.name)) continue
            const stat = lstatSync(path.join(full, file))
            if (!stat.isFile()) continue
            const row = files.get(name) ?? { name, bytes: 0, mtimeMs: 0 }
            row.bytes += stat.size
            row.mtimeMs = Math.max(row.mtimeMs, stat.mtimeMs)
            files.set(name, row)
          } catch { /* removed while scanning */ }
        }
      }
      return [...files.values()]
    },
    totalBytes() {
      let total = 0
      for (const file of this.scan()) total += file.bytes
      return total
    },
  }
}
