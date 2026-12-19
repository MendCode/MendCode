/**
 * A complete third-party client of the HTTP/SSE client contract (docs/client-contract.md): opens the event stream, starts a
 * session, submits a prompt, prints the answer as it streams and asks on the keyboard for each approval.
 *
 *   MENDCODE_URL=http://127.0.0.1:4096 MENDCODE_TOKEN=... bun examples/minimal-client/client.ts "explain this repo"
 *
 * Start the server first: `mendcode serve --dir DATA --cwd PROJECT` (token: `mendcode remote token create --dir DATA --name demo`).
 */
export {}
const base = process.env.MENDCODE_URL ?? "http://127.0.0.1:4096"
const token = process.env.MENDCODE_TOKEN
const message = process.argv.slice(2).join(" ").trim()
if (!token || !message) {
  process.stderr.write('usage: MENDCODE_URL=... MENDCODE_TOKEN=... bun client.ts "prompt"\n')
  process.exit(64)
}
const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" }
const call = async (method: string, route: string, body?: unknown) => {
  const response = await fetch(`${base}${route}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  if (!response.ok) throw new Error(`${method} ${route}: ${response.status}`)
  return response.status === 204 ? undefined : await response.json()
}

/** One line on the keyboard: true for y. */
const approves = (text: string) => (globalThis.prompt(text) ?? "").toLowerCase().startsWith("y")

const health = await call("GET", "/global/health") as { version?: string }
process.stderr.write(`connected to MendCode ${health.version ?? ""}\n`)
const session = await call("POST", "/session", {}) as { id: string }

const stream = await fetch(`${base}/global/event`, { headers })
const decoder = new TextDecoder()
let pending = ""
const done = (async () => {
  for await (const chunk of stream.body!) {
    pending += decoder.decode(chunk, { stream: true })
    for (let end = pending.indexOf("\n\n"); end >= 0; end = pending.indexOf("\n\n")) {
      const frame = pending.slice(0, end)
      pending = pending.slice(end + 2)
      const data = frame.split("\n").find((line) => line.startsWith("data: "))
      if (!data) continue
      const { payload } = JSON.parse(data.slice(6)) as { payload: { type: string; properties: Record<string, any> } }
      const event = payload.properties
      if (event.sessionId !== session.id) continue
      if (payload.type === "item.delta") process.stdout.write(event.text)
      else if (payload.type === "server.request" && event.kind === "question") {
        // A question has its own endpoints: this small client has no way to pick an answer, so it declines it and the agent goes on.
        process.stdout.write(`\n${event.title} (a question: declined, this client only answers approvals)\n`)
        await call("POST", `/question/${event.requestId}/reject`)
      } else if (payload.type === "server.request") {
        const answer = approves(`\n${event.title} [y/N] `)
        await call("POST", `/permission/${event.requestId}/reply`, { reply: answer ? "once" : "reject" })
      } else if (payload.type === "turn.completed" || payload.type === "turn.failed" || payload.type === "turn.cancelled") return
    }
  }
})()
await call("POST", `/session/${session.id}/prompt_async`, { parts: [{ type: "text", text: message }] })
await done
process.stdout.write("\n")
process.exit(0)
