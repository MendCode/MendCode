import { createHash } from "node:crypto"
import { chmod, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import sourceFile from "../assets/computer-linux.py" with { type: "file" }
import { NotDelivered } from "./computer-accessibility"
import { spawnLink, type Link } from "./computer-link"

const PREFIX = "mendcode-computer-"

/** The interpreter the helper runs on; python3 ships with every desktop distribution, and its own X11 and AT-SPI bindings are loaded from it. */
function python() {
  const found = Bun.which("python3")
  if (!found) throw new NotDelivered("Computer use on Linux needs python3. Install it (with python3-gi and gir1.2-atspi-2.0 for the accessibility tree, and libxtst6 for keys and clicks), then try again. No input was sent.")
  return found
}

/**
 * Writes the helper script into the data folder once per version of its source and returns its path. Nothing is compiled or downloaded;
 * older versions are removed.
 */
export async function ensureLinuxHelper(dir: string, signal: AbortSignal): Promise<string> {
  python()
  const source = await Bun.file(sourceFile).text()
  signal.throwIfAborted()
  const folder = path.join(dir, "computer-native")
  const name = `${PREFIX}${createHash("sha256").update(source).digest("hex").slice(0, 16)}.py`
  const script = path.join(folder, name)
  if (await Bun.file(script).exists()) return script
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const partial = `${script}.${process.pid}.tmp`
  await writeFile(partial, source, { mode: 0o600 })
  await chmod(partial, 0o600)
  await rename(partial, script)
  for (const old of await readdir(folder).catch(() => [])) if (old.startsWith(PREFIX) && old.endsWith(".py") && old !== name) await rm(path.join(folder, old), { force: true })
  return script
}

/** The helper runs as a child of the daemon, isolated from the user's Python settings (`-I`) and unbuffered. */
export function launchLinuxHelper(script: string): Promise<Link> {
  return spawnLink([python(), "-I", "-u", script])
}
