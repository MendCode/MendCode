import { expect, test } from "bun:test"
import { boot, openSession } from "./native-harness"

test("long results do not hide older live children or change their stored answers", async () => {
  const h = await boot()
  try {
    const parent = await openSession(h)
    const children = []
    for (let i = 0; i < 64; i++) children.push(await openSession(h))
    const result = "abc😺".repeat(3900)
    children.forEach((taskId, i) => h.store.tasks.put({ taskId, parentId: parent, rootId: parent, depth: 1, generation: 1, description: "scan", agent: "explore", background: true, state: i < 3 ? (["queued", "running", "needs_input"] as const)[i]! : "completed", result: i < 3 ? "" : result, createdAt: i, updatedAt: i }))
    const reply = await h.client.send({ type: "task.list", sessionId: parent })
    expect(reply.ok).toBe(true)
    if (!reply.ok) return
    const tasks = reply.result!.tasks as { taskId: string; result: string }[]
    expect(tasks.map(t => t.taskId)).toEqual([...children.slice(0, 3), ...children.slice(-40)])
    expect(tasks.at(-1)?.result).toContain("full result")
    expect(h.store.tasks.get(children.at(-1)!)?.result).toBe(result)
  } finally { await h.cleanup() }
})
