import os from "node:os"

/**
 * The priority a process runs at. `nice` above 0 yields the processor to everything else; `background` is macOS's own low mode
 * (`taskpolicy -b`), which also holds back its reads of the disk. Both pass from a process to what it starts, so a daemon started
 * by a script run with `nice` stayed slow for every terminal until somebody restarted it from another shell.
 */
export type Priority = { nice: number; background?: true }

/** `<sys/resource.h>`: the background mode of a process, and the policy its disk reads follow. */
const PRIO_DARWIN_PROCESS = 4
const IOPOL_TYPE_DISK = 0
const IOPOL_SCOPE_PROCESS = 0
const IOPOL_IMPORTANT = 1

type Darwin = { background(): boolean; leave(): void }
function darwin(): Darwin | undefined {
  try {
    const { dlopen, FFIType } = require("bun:ffi") as typeof import("bun:ffi")
    const { symbols } = dlopen("libSystem.B.dylib", {
      getpriority: { args: [FFIType.i32, FFIType.u32], returns: FFIType.i32 },
      setpriority: { args: [FFIType.i32, FFIType.u32, FFIType.i32], returns: FFIType.i32 },
      getiopolicy_np: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
      setiopolicy_np: { args: [FFIType.i32, FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    })
    return {
      background: () => symbols.getpriority(PRIO_DARWIN_PROCESS, 0) === 1 || symbols.getiopolicy_np(IOPOL_TYPE_DISK, IOPOL_SCOPE_PROCESS) > IOPOL_IMPORTANT,
      leave() {
        symbols.setpriority(PRIO_DARWIN_PROCESS, 0, 0)
        symbols.setiopolicy_np(IOPOL_TYPE_DISK, IOPOL_SCOPE_PROCESS, 0)
      },
    }
  } catch { return undefined }
}

const nice = () => { try { return os.getPriority(0) } catch { return 0 } }

/**
 * Brings this process back to the normal priority, as far as the system lets it: the background mode can always be left, a `nice`
 * above 0 only by an administrator. Returns what stays low, undefined when nothing does.
 */
export function restorePriority(platform: NodeJS.Platform = process.platform): Priority | undefined {
  const mac = platform === "darwin" ? darwin() : undefined
  if (mac?.background()) mac.leave()
  if (nice() > 0) try { os.setPriority(0, 0) } catch { /* macOS and Linux keep an inherited `nice` for an ordinary user. */ }
  const left: Priority = { nice: nice(), ...(mac?.background() ? { background: true as const } : {}) }
  return left.nice > 0 || left.background ? left : undefined
}

/** `nice 15`, `nice 15 · background`. */
export const priorityText = (priority: Priority) => [...(priority.nice > 0 ? [`nice ${priority.nice}`] : []), ...(priority.background ? ["background"] : [])].join(" · ")
