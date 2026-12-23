import { expect, test } from "bun:test"
import { createIdFactory, type GlobalEvent } from "@mendcode/protocol"
import { createApp } from "../src/ui/app"
import { glyphs, type Line } from "../src/ui/theme"
import { hostLoadLine } from "../src/view/host-load"

test("the line says what is short and which chat or program uses the most", () => {
  expect(hostLoadLine({ kinds: ["cpu"], cores: 14, load: 46, top: { name: "tsc", cores: 6, title: "Fix the parser" } }))
    .toBe("computer overloaded (load 46 on 14 cores) · most used by «Fix the parser» (tsc)")
  expect(hostLoadLine({ kinds: ["memory", "disk"], cores: 8 })).toBe("computer almost out of memory · disk almost full")
  expect(hostLoadLine({ kinds: ["heat"], cores: 8, top: { name: "Game", cores: 3 } })).toBe("computer hot and slowed down · most used by Game")
  expect(hostLoadLine({ kinds: ["cpu"], cores: 8, top: { name: "bun", cores: 3, title: "A very long chat title that would take the whole row" } })).toContain("…» (bun)")
})

test("the line stands above the prompt while the machine is short, whole or cut to the width, and goes away after", () => {
  for (const width of [100, 44]) {
    const frames: string[][] = []
    const screen = { size: { width, height: 24 }, draw: (rows: Line[]) => void frames.push(rows.map((row) => row.map((span) => span.text).join(""))) } as unknown as Parameters<typeof createApp>[0]["screen"]
    const app = createApp({ sessionId: createIdFactory()("session"), screen, directory: "/work/app", exit() {}, schedule: (fn) => fn(), glyphs: glyphs({}), now: () => 1_800_000_000_000, random: () => 0, mode: "balanced", send: (async () => ({ ok: true })) as never })
    const show = (kinds: string[]) => { app.onGlobal({ type: "host.load", gseq: 0, at: 0, level: "severe", kinds, cores: 14, load: 46, top: { name: "tsc", cores: 6, title: "Fix the parser" } } as unknown as GlobalEvent); app.render(); return frames.at(-1)! }
    const rows = show(["cpu"])
    expect(rows.filter((row) => row.includes("computer overloaded"))).toHaveLength(1)
    for (const row of rows) expect(row.trimEnd().length).toBeLessThanOrEqual(width)
    if (process.env.CAPTURE_DIR) console.log(rows.join("\n"))
    expect(show([]).join("\n")).not.toContain("computer overloaded")
    // Its end can pass while the link is down: what was said before is not kept.
    show(["cpu"])
    app.onConnection("reconnecting")
    app.render()
    expect(frames.at(-1)!.join("\n")).not.toContain("computer overloaded")
    app.dispose?.()
  }
})
