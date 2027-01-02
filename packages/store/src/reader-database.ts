import { Database, type Statement } from "bun:sqlite"
import { createSealedFiles, isSealedFile } from "./sealed-file"

const READS = /^\s*(SELECT|WITH|PRAGMA|EXPLAIN|VALUES)\b/i
/** Tables of this connection alone, in its memory: sealed turns are unpacked into one to be read. */
const OWN = /\bTEMP\b/i
const NOTHING_CHANGED = { changes: 0, lastInsertRowid: 0 }

/**
 * The database of a store opened only to read, beside the process that writes it (`openStore`, `reader`). The connection is
 * read-only and every write the store makes while it opens (tables, migrations, marks) does nothing: the writer already did them.
 * Only its own temporary tables are written.
 */
export function openReaderDatabase(dir: string, file: string) {
  if (isSealedFile(file)) throw new Error("[STORE]: a private database is read by its writer alone")
  const live = new Database(file, { readonly: true, strict: true })
  live.run("PRAGMA temp_store = MEMORY")
  live.run("PRAGMA busy_timeout = 5000")
  // One report per process: all of it reads the database as it was at its first read, whatever the writer does meanwhile.
  live.run("BEGIN")
  function statement(sql: string, params?: unknown) {
    let native: Statement | undefined
    return new Proxy({}, {
      get(_target, property) {
        if (!OWN.test(sql) && (property === "run" || !READS.test(sql))) {
          return property === "all" || property === "values" ? () => [] : property === "get" ? () => null : () => NOTHING_CHANGED
        }
        native ??= params === undefined ? live.query(sql) : live.prepare(sql, params as never)
        const value = Reflect.get(native, property, native)
        return typeof value === "function" ? value.bind(native) : value
      },
    })
  }
  const db = new Proxy(live, {
    get(_target, property) {
      if (property === "query" || property === "prepare") return statement
      if (property === "run" || property === "exec") return (sql: string, ...params: never[]) => OWN.test(sql) ? live.run(sql, ...params) : NOTHING_CHANGED
      if (property === "transaction") return (fn: (...args: unknown[]) => unknown) => Object.assign((...args: unknown[]) => fn(...args), { deferred: fn, immediate: fn, exclusive: fn })
      const value = Reflect.get(live, property, live)
      return typeof value === "function" ? value.bind(live) : value
    },
  }) as Database
  return {
    db,
    sealed: createSealedFiles(dir, "chats", () => false),
    groupWrite: <T>(fn: () => T): T => fn(),
    start() {},
    enabled: () => false,
    set(_next: boolean): void { throw new Error("[STORE]: a reader does not change the database") },
  }
}
