import { expect, test } from "bun:test"
import { hasInternetSockets } from "../src/sockets"

test("a process with no internet socket reads as none; one with an open connection reads as holding one", async () => {
  if (process.platform !== "darwin" && process.platform !== "linux") return
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } })
  const quiet = Bun.spawn(["sleep", "30"], { stdout: "ignore", stderr: "ignore" })
  const connected = Bun.spawn(["nc", "127.0.0.1", String(server.port)], { stdin: "pipe", stdout: "ignore", stderr: "ignore" })
  try {
    expect(await hasInternetSockets(quiet.pid)).toBe(false)
    let held: boolean | undefined
    for (let attempt = 0; attempt < 20 && held !== true; attempt++) {
      held = await hasInternetSockets(connected.pid)
      if (held !== true) await Bun.sleep(50)
    }
    expect(held).toBe(true)
    // Not a pid that can be asked about.
    expect(await hasInternetSockets(0)).toBeUndefined()
  } finally {
    quiet.kill()
    connected.kill()
    server.stop(true)
  }
})

test("a platform it cannot read answers undefined", async () => {
  expect(await hasInternetSockets(process.pid, "win32")).toBeUndefined()
})
