/** The macOS helper as an app: one name, one bundle identifier and one path, so System Settings lists a single "MendCode Computer Use". */
export const APP_NAME = "MendCode Computer Use"

/** The helper as the daemon sees it: lines in, lines out, and the process behind them. */
export type Link = { write(text: string): Promise<void>; reader: ReadableStreamDefaultReader<Uint8Array>; end(): void; kill(signal: NodeJS.Signals): void; alive(): boolean; exited: Promise<unknown> }

/**
 * The helper as a plain child of the caller, talking over its standard input and output. On Linux and Windows this is how the helper
 * runs; on macOS it is used for stand-ins in tests, because macOS would attribute Accessibility to the terminal or daemon that started it.
 */
export function launchChild(executable: string): Promise<Link> { return spawnLink([executable]) }

/** Any command as a helper over its standard input and output (the Linux helper runs on python3). */
export async function spawnLink(argv: string[]): Promise<Link> {
  const child = Bun.spawn(argv, { stdin: "pipe", stdout: "pipe", stderr: "ignore" })
  return {
    async write(text) { child.stdin.write(text); await child.stdin.flush() },
    reader: child.stdout.getReader(),
    end() { try { void Promise.resolve(child.stdin.end()).catch(() => {}) } catch { /* already closed */ } },
    kill(signal) { child.kill(signal) },
    alive: () => child.exitCode === null,
    exited: child.exited,
  }
}
