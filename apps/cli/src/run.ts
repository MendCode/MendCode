import type { Client, CommandReply } from "@mendcode/client"
import type { QueueId, SessionEvent, SessionId } from "@mendcode/protocol"
import { compatEnvelope } from "./compat"

export type RunOptions = {
  client: Client
  sessionId: SessionId
  prompt: string
  json: boolean
  compat?: boolean
  approve: boolean
  /** Without an approval flag, `session send` leaves approvals for the owner; standalone runs deny them by default. */
  unapproved?: "deny" | "pending"
  /** With `pending`: stop at the first such approval and say what waits and where (an agent's shell, which sees nothing until the command ends). */
  stopOnPending?: boolean
  /** `--dangerously-skip-permissions`: also allows a command the engine itself flagged in full access, which `approve` alone rejects. */
  skipPermissions?: boolean
  thinking?: boolean
  out: { write(text: string): unknown }
  err: { write(text: string): unknown }
  submit?(): Promise<CommandReply>
  /** Holds the answer back from stdout until `finish` (a schema run prints only the validated JSON). */
  hold?: boolean
  /** Receives the final message of a completed turn (validation, `--output-last-message`); a failure ends the run. */
  finish?(message: string): Promise<import("./run-output").RunFinish>
}

/** What the model reads when a headless run without `--dangerously-skip-permissions` meets a command the engine flagged. */
export const ENGINE_FLAGGED_DENIAL = "headless run: the engine flagged this command as dangerous and --approve does not cover that; the command was not run. Choose a safer approach, or the operator can rerun with --dangerously-skip-permissions"

/**
 * 0 completed, 1 failed (also unwritable output file), 2 stopped, 3 answer rejected by --output-schema, 4 turn limit (--max-turns),
 * 5 the turn completed but an approval was denied for lack of --approve and no tool call succeeded after it; 64 is a usage error before any run.
 * `session send` leaves unapproved requests pending, so it does not produce exit 5.
 */
export const EXIT = { completed: 0, failed: 1, stopped: 2, schema: 3, limit: 4, denied: 5, pending: 6 } as const

/**
 * Headless turn for scripts, CI and VPS use: submits one prompt, streams only that turn's events,
 * answers approvals by policy (deny unless --approve, or leave pending for the owner) and resolves with an exit code.
 */
export function createHeadlessRun(options: RunOptions) {
  let sessionId = options.sessionId
  let queueId: string | undefined
  let turnId: string | undefined
  let settle!: (code: number) => void
  let finished = false
  const done = new Promise<number>((resolve) => (settle = (code) => { finished = true; resolve(code) }))
  const buffered: SessionEvent[] = []
  /** Only the answer goes to stdout; tools, reasoning and compaction are progress on stderr. */
  const answerItems = new Set<string>()
  const reasoningItems = new Set<string>()
  /** Reasoning items that printed text: thinking the provider keeps to itself prints nothing, not an empty `Thinking:` line. */
  const reasoningShown = new Set<string>()
  let answered = false
  /** Text of each answer item, in order, so the last message is known when the turn ends. */
  const answerText = new Map<string, string>()
  const quiet = options.json || options.hold === true
  const toolItems = new Set<string>()
  /** Tool calls refused because `--approve` was not passed; their own completion is not work that succeeded. */
  const deniedItems = new Set<string>()
  /** An approval was denied for lack of `--approve` and no tool call has succeeded since: the turn ends as `EXIT.denied`. */
  let blocked = false

  /** The turn's last event arrived; the run settles after `finish`, and nothing after that event belongs to the turn. */
  let ended = false
  /** The turn failed and the run asked the daemon a question to learn whether a usage-limit pause follows (its events come before the answer). */
  let failure: Extract<SessionEvent, { type: "turn.failed" }> | undefined
  /** The daemon armed the turn's usage-limit pause: the run waits for the resumed turn and follows it as the same work. */
  let awaitingResume = false
  /** The last usage-limit event of the failed turn, seen while the run's question was on its way. */
  let limitState: Extract<SessionEvent, { type: "usage.limit" }> | undefined

  function fail(event: Extract<SessionEvent, { type: "turn.failed" }>) {
    options.err.write(`error: ${event.error.code}: ${event.error.message}\n`)
    settle(event.error.code === "max_steps" ? EXIT.limit : EXIT.failed)
  }

  /** A usage-limit pause of the run's turn changed: armed, the run keeps waiting; one that needs the user ends the run as failed. */
  function onUsageLimit(event: Extract<SessionEvent, { type: "usage.limit" }>) {
    if (event.state === "resumed") { awaitingResume = true; return }
    if (event.state === "scheduled") {
      if (!awaitingResume && !options.json) options.err.write(`usage limit reached; the turn resumes by itself${event.resetsAt ? ` at ${new Date(event.resetsAt).toLocaleTimeString()}` : ""} and this run waits for it (ctrl+c stops waiting; the session still resumes)\n`)
      awaitingResume = true
      return
    }
    awaitingResume = false
    ended = true
    options.err.write(`error: usage limit: ${event.message} \nthe turn waits for you to resume it (pause ${event.state}): mendcode session attach ${sessionId}\n`)
    settle(EXIT.failed)
  }

  function handle(event: SessionEvent) {
    if (finished || ended || event.sessionId !== sessionId) return
    if (!turnId) {
      if (event.type === "turn.started" && queueId && (event.queueId === queueId || event.joinedQueueIds?.includes(queueId as QueueId))) turnId = event.turnId
      else return
    }
    // The resumed turn is a new turn that starts with the daemon's own "pick it back up" message: the run follows it.
    // It may come before the answer to the run's question (events replayed after a reconnect): the pause seen since the failure counts too.
    const resumable = awaitingResume || failure !== undefined && (limitState?.state === "scheduled" || limitState?.state === "resumed")
    if (resumable && event.type === "item.started" && event.kind === "user_message" && event.meta?.usageLimit === "resume") {
      awaitingResume = false
      failure = undefined
      limitState = undefined
      turnId = event.turnId
      return
    }
    if (event.type === "usage.limit") {
      if (event.turnId !== turnId) return
      if (options.json) options.out.write(`${JSON.stringify(options.compat ? compatEnvelope({ kind: "event", event }) : event)}\n`)
      // Right after the failure the answer to the run's question decides; before it, only remember the state.
      if (failure) limitState = event
      else onUsageLimit(event)
      return
    }
    if ("turnId" in event && event.turnId !== turnId) return
    if (event.type === "turn.completed" || event.type === "turn.cancelled" || event.type === "turn.interrupted") ended = true
    if (options.json) {
      const output = options.compat
        ? event.type === "turn.completed"
          ? compatEnvelope({ kind: "result", command: "session.completed", data: { sessionId: event.sessionId, status: "completed", ...(blocked ? { approvalDenied: true } : {}) } }, event.at)
          : event.type === "turn.failed"
            ? compatEnvelope({ kind: "error", command: "run", error: { ...event.error, sessionId: event.sessionId } }, event.at)
            : compatEnvelope({ kind: "event", event })
        : event
      options.out.write(`${JSON.stringify(output)}\n`)
    }
    switch (event.type) {
      case "item.started":
        if (event.kind === "agent_message") {
          // Separate answers of successive model steps so they never run together.
          if (answered && !quiet) options.out.write("\n\n")
          answerItems.add(event.itemId)
          answerText.set(event.itemId, "")
          answered = true
        } else if (event.kind === "reasoning" && options.thinking) {
          reasoningItems.add(event.itemId)
        } else if (event.kind === "tool_call") {
          toolItems.add(event.itemId)
          if (!options.json) options.err.write(`◆ ${String(event.meta?.tool ?? "tool")}\n`)
        } else if (!options.json && event.kind === "compaction") options.err.write("◆ compacting context\n")
        break
      case "item.delta":
        if (answerItems.has(event.itemId)) {
          answerText.set(event.itemId, (answerText.get(event.itemId) ?? "") + event.text)
          if (!quiet) options.out.write(event.text)
        } else if (!options.json && reasoningItems.has(event.itemId) && event.text) {
          if (!reasoningShown.has(event.itemId)) options.out.write("Thinking: ")
          reasoningShown.add(event.itemId)
          options.out.write(event.text)
        }
        break
      case "item.completed":
        if (answerItems.has(event.itemId) && !answerText.get(event.itemId) && event.text) answerText.set(event.itemId, event.text)
        if (!options.json && reasoningShown.has(event.itemId)) options.out.write("\n")
        // The model went on and something ran: the denial did not decide the turn.
        if (event.status === "ok" && toolItems.has(event.itemId) && !deniedItems.has(event.itemId)) blocked = false
        break
      case "server.request":
        if (event.turnId !== turnId) break
        if (event.kind === "question") {
          if (!options.json) options.err.write(`? ${event.title} → no one to answer in a headless run\n`)
          void options.client.send({
            type: "request.resolve",
            sessionId,
            requestId: event.requestId,
            decision: { kind: "deny", reason: "headless run: nobody can answer; decide with your best judgment and state the assumption" },
          })
          break
        }
        if (!options.approve && !options.skipPermissions && options.unapproved === "pending") {
          // Nobody here may answer it: say what waits and where. An agent's shell stops waiting instead of running into its timeout;
          // a person at a terminal keeps waiting for the owner's answer.
          options.err.write(`waiting for approval in ${sessionId}: ${event.title}${event.detail ? `: ${event.detail}` : ""}. Answer it where the session is open (mendcode session attach ${sessionId})${options.stopOnPending ? `, then mendcode session wait ${sessionId}` : ""}\n`)
          if (options.stopOnPending) settle(EXIT.pending)
          break
        }
        if (event.engineFlagged) {
          // The engine's own safety check, raised although the session is in full access: `--approve` never covers it, only `--dangerously-skip-permissions` does.
          const skipped = options.skipPermissions === true
          if (!options.json) options.err.write(`? ${event.title}: ${event.detail} → ${skipped ? "approved" : "denied"} (${skipped ? "--dangerously-skip-permissions" : "the engine flagged this command; --approve does not cover it, pass --dangerously-skip-permissions to allow it"})\n`)
          void options.client.send({
            type: "request.resolve",
            sessionId,
            requestId: event.requestId,
            decision: skipped ? { kind: "approve", scope: "once" } : { kind: "deny", reason: ENGINE_FLAGGED_DENIAL },
          })
          break
        }
        if (!options.approve) {
          blocked = true
          if (event.itemId) deniedItems.add(event.itemId)
        }
        if (!options.json) options.err.write(`? ${event.title}: ${event.detail} → ${options.approve ? "approved" : "denied"} (${options.approve ? "--approve" : "pass --approve to allow"})\n`)
        void options.client.send({
          type: "request.resolve",
          sessionId,
          requestId: event.requestId,
          decision: options.approve ? { kind: "approve", scope: "once" } : { kind: "deny", reason: "headless run without --approve" },
        })
        break
      case "turn.completed":
        if (event.turnId === turnId) {
          const message = [...answerText.values()].filter((text) => text.trim()).at(-1) ?? ""
          void (options.finish ? options.finish(message) : Promise.resolve({ ok: true as const, text: message })).then((outcome) => {
            if (!outcome.ok) {
              for (const line of outcome.errors) options.err.write(`error: ${line}\n`)
              if (!outcome.io) options.err.write("error: the final answer does not match --output-schema\n")
              return settle(outcome.io ? EXIT.failed : EXIT.schema)
            }
            if (options.hold && !options.json) options.out.write(`${outcome.text}\n`)
            else if (!options.json) options.out.write("\n")
            if (blocked && !options.json) options.err.write("error: an approval was denied and nothing ran after it; pass --approve to allow it\n")
            settle(blocked ? EXIT.denied : EXIT.completed)
          })
        }
        break
      case "turn.failed":
        if (event.turnId === turnId) {
          // The daemon opens a usage-limit pause right after the failure, before it answers anything this run asks next:
          // the answer to one cheap read tells whether the turn waits for its reset or the run ends here.
          failure = event
          limitState = undefined
          const decide = () => {
            // Already decided: the resumed turn came first (and may have failed on its own since).
            if (failure !== event) return
            const limit = limitState
            failure = undefined
            limitState = undefined
            if (finished) return
            if (limit) return onUsageLimit(limit)
            ended = true
            fail(event)
          }
          void options.client.send({ type: "session.get", sessionId }).then(decide, decide)
        }
        break
      case "turn.cancelled":
      case "turn.interrupted":
        if (event.turnId === turnId) settle(EXIT.stopped)
        break
    }
  }

  return {
    get sessionId() { return sessionId },
    onEvent(event: SessionEvent) {
      if (queueId) handle(event)
      else buffered.push(event)
    },
    async start() {
      // The subscription replays existing requests before submission. A new turn cannot start while an older one awaits its owner.
      const pending = new Map<string, Extract<SessionEvent, { type: "server.request" }>>()
      for (const event of buffered) {
        if (event.sessionId !== sessionId) continue
        if (event.type === "server.request") pending.set(event.requestId, event)
        else if (event.type === "server.request.resolved") pending.delete(event.requestId)
      }
      if ([...pending.values()].some((request) => request.kind === "approval")) {
        const message = "this session has a pending approval; answer it from /workflows or attach to the session before running another message"
        if (options.compat) options.out.write(`${JSON.stringify(compatEnvelope({ kind: "error", command: "run", error: { code: "approval_pending", message, sessionId } }))}\n`)
        else options.err.write(`error: ${message}\n`)
        settle(EXIT.failed)
        return done
      }
      const reply = await (options.submit?.() ?? options.client.send({ type: "user.submit", sessionId: options.sessionId, text: options.prompt, attachments: [] }))
      if (!reply.ok) {
        if (options.compat) options.out.write(`${JSON.stringify(compatEnvelope({ kind: "error", command: "run", error: reply.error }))}\n`)
        else options.err.write(`error: ${reply.error.message}\n`)
        settle(EXIT.failed)
        return done
      }
      if (reply.result?.handled === true) {
        if (!options.json && reply.result.notice) options.out.write(`${reply.result.notice}\n`)
        settle(EXIT.completed)
        return done
      }
      if (typeof reply.result?.queueId !== "string") {
        options.err.write("error: submission did not return a queue id\n")
        settle(EXIT.failed)
        return done
      }
      queueId = String(reply.result?.queueId)
      const task = reply.result?.task as import("@mendcode/protocol").TaskRecord | undefined
      if (task) {
        sessionId = task.taskId
        const subscribed = await options.client.subscribe(sessionId, 0)
        if (!subscribed.ok) { options.err.write(`error: ${subscribed.error.message}\n`); settle(EXIT.failed); return done }
      }
      for (const event of buffered.splice(0)) handle(event)
      return done
    },
    done,
  }
}
