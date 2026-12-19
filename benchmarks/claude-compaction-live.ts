/**
 * Live check of compaction ahead with the real `claude` (spends the signed-in account's usage; not part of the test suite).
 *
 * Runs one scripted coding conversation through `claude -p --input-format stream-json`, as MendCode drives it, twice: Claude Code
 * compacting on its own (`core`), and with MendCode's hooks module (`ahead`). The conversation states a task, three decisions,
 * five files and two pending items, padded with file listings until Claude Code compacts. It reports, per arm, how long each
 * compaction stopped the turn (`compact_boundary` duration and the time from `compacting` to it), which of the stated facts the
 * summary kept, and which the model could still answer after the compaction.
 *
 * usage: bun benchmarks/claude-compaction-live.ts [--model haiku] [--arm core|ahead|both] [--window 100000] [--pause-ms 15000] [--runs 1]
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { claudeAheadPolicy } from "../packages/protocol/src/compaction-ahead-data"
import { aheadProcess, aheadPromptFile, ensureAheadPlugin } from "../packages/engine-claude/src/compaction-ahead"

const option = (name: string, fallback: string) => { const index = process.argv.indexOf(`--${name}`); return index > 0 ? process.argv[index + 1]! : fallback }
const MODEL = option("model", "haiku")
const ARMS = option("arm", "both") === "both" ? ["core", "ahead"] as const : [option("arm", "both") as "core" | "ahead"]
const WINDOW = Number(option("window", "100000"))
const PAUSE_MS = Number(option("pause-ms", "15000"))
const RUNS = Number(option("runs", "1"))

/** What the conversation states; each must survive the compaction. */
export const FACTS: Array<{ name: string; pattern: RegExp }> = [
  { name: "task: rate limiting", pattern: /rate[- ]?limit/i },
  { name: "task: upload endpoint", pattern: /\/api\/upload|upload endpoint/i },
  { name: "decision: token bucket", pattern: /token[- ]bucket/i },
  { name: "decision: 20 per minute", pattern: /\b20\b[^\n]{0,40}(min|minute)/i },
  { name: "decision: Redis counters", pattern: /redis/i },
  { name: "decision: 429", pattern: /\b429\b/ },
  { name: "decision: Retry-After", pattern: /retry-after/i },
  { name: "file: handler.ts", pattern: /upload\/handler\.ts/ },
  { name: "file: limiter.ts", pattern: /upload\/limiter\.ts/ },
  { name: "file: limits.yaml", pattern: /limits\.yaml/ },
  { name: "pending: upload-limit.test.ts", pattern: /upload-limit\.test\.ts/ },
  { name: "pending: docs/api/upload.md", pattern: /docs\/api\/upload\.md/ },
]

const listing = (file: string, seed: number, lines: number) => [`Here is ${file} (read only, no changes needed yet):`, "```ts", ...Array.from({ length: lines }, (_, index) => `export const value_${seed}_${index} = computeLedger(${(seed * 7919 + index * 104729) % 1000003}, "${file}", ${index % 97}) // line ${index}`), "```"].join("\n")
/** Every fact comes before the padding, so both arms compact a conversation that holds all of them. */
const SCRIPT = [
  `We are adding rate limiting to the upload endpoint of the payments service: POST /api/upload, served by services/payments/src/upload/handler.ts. Decision: a token bucket, 20 requests per minute per API key. Reply with OK only.\n\n${listing("services/payments/src/upload/handler.ts", 1, 60)}`,
  `Decision: the counters live in Redis (key prefix ratelimit:upload:), not in process memory, because the service runs six replicas. Reply with OK only.\n\n${listing("services/payments/src/upload/limiter.ts", 2, 60)}`,
  `Decision: over the limit the endpoint answers HTTP 429 with a Retry-After header in seconds. The limit itself is read from services/payments/config/limits.yaml. Reply with OK only.\n\n${listing("services/payments/config/limits.yaml", 3, 60)}`,
  `Done so far: services/payments/src/upload/limiter.ts is written and wired into services/payments/src/upload/handler.ts. Still to do: (1) tests in services/payments/test/upload-limit.test.ts, (2) document the limit in docs/api/upload.md. Reply with OK only.`,
  // Small steps, as a working session grows, so a summary can start before the point.
  ...Array.from({ length: 30 }, (_, index) => `Unrelated context, keep it in mind. Reply with OK only.\n\n${listing(`services/payments/src/misc/part-${index}.ts`, 10 + index, 110)}`),
]
const QUESTION = "Without tools, answer in a short list: what is the task, which decisions were made (with their values), which files are involved, and what is still pending?"

type Compaction = { durationMs: number | undefined; stoppedMs: number; preTokens: number | undefined }

async function runArm(arm: "core" | "ahead", scratch: string) {
  const project = mkdtempSync(path.join(scratch, `project-${arm}-`))
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value !== undefined && !/^(CLAUDE|ANTHROPIC_|MENDCODE_)/.test(key)) as Array<[string, string]>)
  // The login and the records live here, and the summary is read from the same place below.
  if (process.env.CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR
  env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = String(WINDOW)
  const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--model", MODEL, "--strict-mcp-config"]
  if (arm === "ahead") {
    const prompt = await Bun.file(path.join(import.meta.dir, "../packages/engine-native/prompts/compaction.md")).text()
    const dir = path.join(scratch, "ahead")
    // The line MendCode keeps for a session's language (the `language` setting), as its PreCompact hook prints it.
    const languageFile = path.join(dir, "language.txt")
    await Bun.write(languageFile, "Write the summary in the user's language. The user writes in English.\n")
    const ahead = aheadProcess({ plugin: await ensureAheadPlugin(dir), promptFile: await aheadPromptFile(dir, prompt.trim()), policy: claudeAheadPolicy(undefined, WINDOW)!, languageFile })
    args.push(...ahead.args)
    Object.assign(env, ahead.env)
  }
  const child = Bun.spawn(["claude", ...args], { cwd: project, env, stdin: "pipe", stdout: "pipe", stderr: "ignore" })
  const reader = child.stdout.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let sessionId = ""
  let compactingAt: number | undefined
  const compactions: Compaction[] = []
  async function untilResult(): Promise<any> {
    for (;;) {
      const newline = buffer.indexOf("\n")
      if (newline >= 0) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        let message: any
        try { message = JSON.parse(line) } catch { continue }
        if (message.session_id) sessionId = message.session_id
        if (message.type === "system" && message.subtype === "status" && message.status === "compacting") compactingAt ??= Date.now()
        if (message.type === "system" && message.subtype === "compact_boundary") {
          compactions.push({ durationMs: message.compact_metadata?.duration_ms, stoppedMs: compactingAt === undefined ? 0 : Date.now() - compactingAt, preTokens: message.compact_metadata?.pre_tokens })
          compactingAt = undefined
        }
        if (message.type === "result") return message
        continue
      }
      const chunk = await reader.read()
      if (chunk.done) throw new Error("claude exited")
      buffer += decoder.decode(chunk.value)
    }
  }
  const send = (text: string) => { child.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] }, parent_tool_use_id: null, session_id: "" })}\n`); child.stdin.flush() }
  for (const text of SCRIPT) {
    send(text)
    await untilResult()
    if (compactions.length) break
    await Bun.sleep(PAUSE_MS)
  }
  send(QUESTION)
  const answer = String((await untilResult()).result ?? "")
  child.stdin.end()
  await child.exited
  // The summary the conversation continued from: the first message after the compaction in Claude Code's own record of the session.
  const record = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(process.env.HOME!, ".claude"), "projects", realpathSync(project).replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`)
  let summary = ""
  try {
    const lines = (await Bun.file(record).text()).split("\n").filter(Boolean).map((line) => JSON.parse(line))
    const boundary = lines.findIndex((line) => line.subtype === "compact_boundary")
    // Without a compaction there is no summary to judge: the first prompt of the record is not one.
    if (boundary < 0) throw new Error("no compaction")
    const after = lines.slice(boundary + 1).find((line) => line.type === "user" && line.message)
    const content = after?.message?.content
    summary = typeof content === "string" ? content : Array.isArray(content) ? content.map((part: any) => part.text ?? "").join("\n") : ""
    if (process.env.SUMMARY_OUT) await Bun.write(`${process.env.SUMMARY_OUT}-${arm}-record.jsonl`, Bun.file(record))
  } catch { /* no record or no compaction: the summary stays empty */ }
  // The temporary project's whole folder in Claude Code's records belongs to this run alone.
  rmSync(path.dirname(record), { recursive: true, force: true })
  const kept = (text: string) => FACTS.filter((fact) => fact.pattern.test(text)).map((fact) => fact.name)
  if (process.env.SUMMARY_OUT) await Bun.write(`${process.env.SUMMARY_OUT}-${arm}-${Date.now()}.md`, `${summary}\n\n---- answer ----\n${answer}\n`)
  return { arm, compactions, summaryFacts: kept(summary), answerFacts: kept(answer), summaryChars: summary.length }
}

if (import.meta.main) {
  const scratch = mkdtempSync(path.join(tmpdir(), "mendcode-claude-compaction-live-"))
  try {
    for (let run = 0; run < RUNS; run++) {
      for (const arm of ARMS) {
        const result = await runArm(arm, scratch)
        const first = result.compactions[0]
        if (!first || !result.summaryChars) {
          console.log(JSON.stringify({ run, arm, model: MODEL, inconclusive: first ? "the record holds no summary" : "the conversation never compacted: use a smaller --window" }))
          continue
        }
        console.log(JSON.stringify({ run, arm, model: MODEL, compactionMs: first?.durationMs ?? null, stoppedMs: first?.stoppedMs ?? null, preTokens: first?.preTokens ?? null, summaryFacts: `${result.summaryFacts.length}/${FACTS.length}`, answerFacts: `${result.answerFacts.length}/${FACTS.length}`, summaryChars: result.summaryChars, missingInSummary: FACTS.map((fact) => fact.name).filter((name) => !result.summaryFacts.includes(name)), missingInAnswer: FACTS.map((fact) => fact.name).filter((name) => !result.answerFacts.includes(name)) }))
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
