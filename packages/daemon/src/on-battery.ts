import { execFile } from "node:child_process"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"

const read = (file: string) => readFile(file, "utf8").then((text) => text.trim(), () => undefined)
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT"

/**
 * Linux: a battery of the computer itself is discharging (not that of a mouse or a headset, whose scope is `Device`).
 * Undefined when the power supplies cannot be read; a system that lists none has no battery.
 */
export async function linuxOnBattery(root = "/sys/class/power_supply") {
  const names = await readdir(root).catch((error) => missing(error) ? [] : undefined)
  let known = names !== undefined
  for (const name of names ?? []) {
    const at = (file: string) => read(path.join(root, name, file))
    const type = await at("type")
    if (type === undefined) known = false
    if (type !== "Battery" || await at("scope") === "Device") continue
    const status = await at("status")
    if (status === "Discharging") return true
    if (status === undefined) known = false
  }
  return known ? false : undefined
}

/** Whether the computer runs on its battery now; undefined when that cannot be told. False on Windows, where it is not read. */
export async function onBattery(): Promise<boolean | undefined> {
  if (process.platform === "linux") return linuxOnBattery()
  if (process.platform !== "darwin") return false
  return new Promise((resolve) => execFile("/usr/bin/pmset", ["-g", "batt"], { timeout: 5_000 }, (error, out) => resolve(error ? undefined : out.includes("'Battery Power'"))))
}
