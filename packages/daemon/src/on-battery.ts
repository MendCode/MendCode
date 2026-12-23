import { execFile } from "node:child_process"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"

const read = (file: string) => readFile(file, "utf8").then((text) => text.trim(), () => "")

/** Linux: a battery of the computer itself is discharging (not that of a mouse or a headset, whose scope is `Device`). */
export async function linuxOnBattery(root = "/sys/class/power_supply") {
  for (const name of await readdir(root).catch(() => [])) {
    const at = (file: string) => read(path.join(root, name, file))
    if (await at("type") === "Battery" && await at("scope") !== "Device" && await at("status") === "Discharging") return true
  }
  return false
}

/** Whether the computer runs on its battery now. False where that cannot be read (Windows, no battery). */
export async function onBattery(): Promise<boolean> {
  if (process.platform === "linux") return linuxOnBattery()
  if (process.platform !== "darwin") return false
  return new Promise((resolve) => execFile("/usr/bin/pmset", ["-g", "batt"], { timeout: 5_000 }, (error, out) => resolve(!error && out.includes("'Battery Power'"))))
}
