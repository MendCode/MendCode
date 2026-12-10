import type { NativeOptions } from "./computer-native"

/**
 * The operating system a compiled binary was built for (scripts/build.ts defines it); undefined when MendCode runs from source. A
 * binary then carries only its own system's helper: the branches for the others are dropped at build time, with their sources.
 */
declare const MENDCODE_TARGET_OS: string | undefined

/** The systems native computer control works on. */
export const COMPUTER_SYSTEMS = new Set(["darwin", "linux", "win32"])

/** How this system's helper is made and started. Each one loads only when the first computer tool runs. */
export function helperOptions(platform: string, dir: string): NativeOptions {
  if ((typeof MENDCODE_TARGET_OS !== "string" || MENDCODE_TARGET_OS === "darwin") && platform === "darwin") {
    return {
      ensure: (signal) => import("./computer-app").then((app) => app.ensureApp(dir, signal)),
      launch: (executable, signal) => import("./computer-app").then((app) => app.launchApp(executable, dir, signal)),
    }
  }
  if ((typeof MENDCODE_TARGET_OS !== "string" || MENDCODE_TARGET_OS === "linux") && platform === "linux") {
    return {
      ensure: (signal) => import("./computer-linux").then((linux) => linux.ensureLinuxHelper(dir, signal)),
      launch: (script) => import("./computer-linux").then((linux) => linux.launchLinuxHelper(script)),
    }
  }
  if ((typeof MENDCODE_TARGET_OS !== "string" || MENDCODE_TARGET_OS === "win32") && platform === "win32") {
    return {
      ensure: (signal) => import("./computer-windows").then((windows) => windows.ensureWindowsHelper(dir, signal)),
      launch: (executable) => import("./computer-link").then((link) => link.launchChild(executable)),
    }
  }
  return {}
}
