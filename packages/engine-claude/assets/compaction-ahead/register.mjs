// MendCode's compaction ahead for Claude Code (docs/compaction.md, "Compaction ahead"). MendCode writes this hooks module to its data
// folder and hands it to the `claude` processes it starts with `--plugin-dir`: Claude Code's own background summary ("precompute")
// does not run in `claude -p`, so without this every automatic compaction stops the turn while the summary is written.
//
// Past MENDCODE_AHEAD_AT tokens, a main-thread request is followed by `$.model.complete({ from: { upTo } })`: the conversation as
// its last request sent it, up to a known row and read from the prompt cache, with the compaction prompt after it, written in the
// background while the turn goes on. When Claude
// Code then compacts (`session.compact`, at its point or on `/compact`), a ready summary answers at once: the summary in place of the
// messages it covers, and every later message kept as it is. A summary still being written is awaited (it started earlier than a new
// one would). Anything that no longer fits (the conversation changed under it, a subagent's loop, `/compact` with instructions of its
// own, a tail too long, a failed fork) leaves the compaction to Claude Code. A ready summary is kept in the session's own file
// (MENDCODE_AHEAD_READY_FILE) until a compaction uses it: MendCode starts a process per turn, and a new one takes it up from there.

const SUMMARY_PREFIX = "Summary of the conversation so far (earlier messages were compacted):"
const CONTINUED = "This session is being continued from a previous conversation"
const RESUME = "The newest messages after this summary are kept verbatim. Continue the latest user request from where it stopped, without asking for confirmation, and reply in the language of the latest real user message."
const LANGUAGE_LINE = "Write the summary in the user's language."
const TOOL_CALL_TEXT = /<tool_call\b|"recipient_name"\s*:|\bmulti_tool_use\.parallel\b|^\s*to=[\w.-]+/im
/** Background summaries one compaction may start: a dropped one may be written again, a bounded number of times. */
const STARTS_PER_GENERATION = 3
/** A tail longer than this share of the compaction point would leave the next compaction close: Claude Code writes its own then. */
const MAX_TAIL_SHARE = 0.5
/**
 * How long a compaction waits for a summary still being written before Claude Code starts its own beside it; the first one done is
 * used. Claude Code skips a hook after 40 seconds of its own time (time inside `next` is not counted), which threw the wait away.
 */
const WAIT_ALONE_MS = 25_000
/** A reply this short with no heading is no summary of a conversation (an "OK" that answers the conversation instead). */
const MIN_PLAIN_SUMMARY = 200

let config
let entry
let starts = 0
let restored = false
/** The newest row of the conversation as each of the last two requests was sent: what lies up to one of them is whole steps. */
let sent = []

async function settings($) {
  if (config) return config
  const [at, point, promptFile, languageFile, maxTurns, readyFile] = await Promise.all([
    $.env.get("MENDCODE_AHEAD_AT"),
    $.env.get("MENDCODE_AHEAD_POINT"),
    $.env.get("MENDCODE_AHEAD_PROMPT_FILE"),
    $.env.get("MENDCODE_AHEAD_LANGUAGE_FILE"),
    $.env.get("MENDCODE_AHEAD_MAX_TURNS"),
    $.env.get("MENDCODE_AHEAD_READY_FILE"),
  ])
  config = { at: Number(at), point: Number(point), promptFile, languageFile, maxTurns: Number(maxTurns) > 0 ? Number(maxTurns) : 20, readyFile }
  return config
}

async function readText($, file) {
  if (!file) return ""
  try { return (await $.fs.read(file)).trim() } catch { return "" }
}

/**
 * What identifies a stretch of the conversation across reads: a 53-bit digest of every message's role, whole text and tool call ids. A
 * call's id is its own for ever, so its input and its result need no reading (and Claude Code may clear an old result in between).
 * The order of the messages does not count: a compaction lists the results of a step after all its calls, a read as they arrived.
 */
export function fingerprint(messages) {
  let [a, b] = [0, 0]
  let [allA, allB] = [0xdeadbeef, 0x41c6ce57]
  const add = (text) => {
    // The length first, so no two ways of cutting the same characters into messages are alike.
    for (const part of [`${text.length}:`, text]) {
      for (let index = 0; index < part.length; index++) {
        const code = part.charCodeAt(index)
        a = Math.imul(a ^ code, 2654435761)
        b = Math.imul(b ^ code, 1597334677)
      }
    }
  }
  for (const message of messages) {
    a = 0xdeadbeef
    b = 0x41c6ce57
    add(message.role)
    add(message.text)
    for (const use of message.toolUses ?? []) add(`use ${use.tool_use_id}`)
    for (const result of message.toolResults ?? []) add(`result ${result.tool_use_id}`)
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
    allA = (allA + a) | 0
    allB = (allB + b) | 0
  }
  return `${messages.length}-${(4294967296 * (2097151 & allB) + (allA >>> 0)).toString(36)}`
}

/** A rough token count of messages (4 characters a token), enough to tell a short tail from a long one. A call's own `text` repeats its result. */
export function estimateTokens(messages) {
  let characters = 0
  for (const message of messages) {
    characters += message.text.length
    for (const use of message.toolUses ?? []) characters += JSON.stringify(use.input ?? {}).length
    for (const result of message.toolResults ?? []) characters += result.text?.length ?? 0
  }
  return Math.ceil(characters / 4)
}

/** Tokens the request was answered over, its answer included: what the next request starts from. */
export function contextTokens(usage) {
  if (!usage) return 0
  return (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.output_tokens ?? 0)
}

/** A `/compact` MendCode sent with no instructions of the user's: empty, or only the language line it adds. */
export function plainCompact(instructions) {
  const text = (instructions ?? "").trim()
  return !text || (text.startsWith(LANGUAGE_LINE) && !text.includes("\n\n"))
}

const hasSummary = (message) => message?.role === "user" && (message.text.startsWith(SUMMARY_PREFIX) || message.text.startsWith(CONTINUED))

export function summaryRequest(prompt, language, updating) {
  const anchor = updating
    ? "Update the anchored summary at the start of the conversation above (the message that begins with the earlier-summary notice) using the newer history after it. Preserve still-true details, remove stale details and merge in the new facts."
    : "Create a new anchored summary from the conversation history above."
  return [anchor, prompt, language, "Compaction has no tools: answer with the summary text only."].filter(Boolean).join("\n\n")
}

/** The ready summary in the session's file, or an empty file when there is none to keep. A file that cannot be written costs only a new summary. */
async function keep($, mine) {
  const { readyFile } = await settings($)
  if (!readyFile) return
  const text = mine ? JSON.stringify({ prefix: mine.prefix, covered: mine.covered, turns: mine.turns, text: mine.text }) : ""
  try { await $.fs.write(readyFile, text) } catch { /* the next process writes its own */ }
}

/** Takes up the summary an earlier process of this session left ready, once per process. One that no longer fits is refused when it is used. */
async function restore($) {
  if (restored) return
  restored = true
  const { readyFile } = await settings($)
  const text = await readText($, readyFile)
  if (!text || entry) return
  try {
    const kept = JSON.parse(text)
    if (typeof kept.text === "string" && kept.text && typeof kept.prefix === "string" && Number.isInteger(kept.covered) && kept.covered > 0) {
      entry = { state: "ready", prefix: kept.prefix, covered: kept.covered, turns: Number(kept.turns) || 0, text: kept.text, kept: true }
    }
  } catch { /* half written: none */ }
}

async function reset($) {
  const had = entry?.state === "ready"
  entry = undefined
  starts = 0
  if (had) await keep($)
}

async function drop($, mine) {
  if (entry !== mine) return
  entry = undefined
  if (mine.state === "ready") await keep($)
}

/** Rows `$.model.complete({ from: { upTo } })` may end at, newest first: user messages (a prompt or tool results). */
const UP_TO_CANDIDATES = 3
const REFUSED_ROW = /nothing to read/i

/**
 * Notes the newest row the conversation holds as a request is about to be sent. Tools run while the answer still streams, so by its
 * end several results of its own may be in the conversation, none of them sent yet: a summary ends at or before this row instead.
 */
async function noteSent($) {
  const { at } = await settings($)
  if (!(at > 0)) return
  sent = [(await $.session.messages({ last: 1 }))[0]?.uuid, sent[0]]
}

/**
 * How many rows a summary read up to `rows[index]` stands for: whole steps only, so no result is kept without its call. When the row
 * is not the last of its step, the step stays in the tail (the summary may hold it too).
 */
function wholeSteps(rows, index) {
  for (const uuid of sent) {
    const end = uuid ? rows.findLastIndex((row) => row.uuid === uuid) : -1
    if (end >= 0 && end <= index) return end + 1
  }
  // Rows from before this process: a loaded conversation lists a step's calls, then its results.
  let end = index
  if (rows[end + 1]?.role === "user") {
    while (end >= 0 && rows[end].role === "user") end--
    while (end >= 0 && rows[end].role === "assistant") end--
  }
  return end + 1
}

async function maybeStart($, usage) {
  const { at, point, promptFile, languageFile } = await settings($)
  if (!(at > 0) || contextTokens(usage) < at) return
  await restore($)
  if (entry?.kept) {
    // Left by an earlier process: one the conversation no longer holds (an undo, a fork) gives way to a new one now, not at the point.
    entry.kept = false
    if (!aheadMessages(entry, await $.session.messages({ last: 4096 }), point)) await drop($, entry)
  }
  if (entry || starts >= STARTS_PER_GENERATION) return
  // Rows with their ids (a read that names `last`); the summary covers the conversation up to one of them, exactly.
  const rows = await $.session.messages({ last: 4096 })
  const candidates = []
  const newest = sent[0] ? rows.findLastIndex((row) => row.uuid === sent[0]) : -1
  for (let index = newest >= 0 ? newest : rows.length - 1; index >= 0 && candidates.length < UP_TO_CANDIDATES; index--) {
    const covered = rows[index].role === "user" && rows[index].uuid ? wholeSteps(rows, index) : 0
    if (covered) candidates.push({ upTo: rows[index].uuid, covered })
  }
  if (!candidates.length) return
  const [prompt, language] = await Promise.all([readText($, promptFile), readText($, languageFile)])
  if (!prompt) return
  starts++
  const mine = { state: "writing", turns: 0 }
  entry = mine
  const request = summaryRequest(prompt, language, hasSummary(rows[0]))
  mine.done = (async () => {
    // The conversation as its last request sent it, read from the prompt cache, up to the newest row that request holds: the row
    // just sent may not be in it yet, and Claude Code refuses a row it does not hold.
    for (const { upTo, covered } of candidates) {
      let reply
      try {
        reply = await $.model.complete({ from: { upTo }, prompt: request })
      } catch (error) {
        if (REFUSED_ROW.test(String(error?.message ?? error))) continue
        return drop($, mine)
      }
      const text = reply?.isAnswered ? reply.text.trim() : ""
      if (!text || TOOL_CALL_TEXT.test(text) || (text.length < MIN_PLAIN_SUMMARY && !/^#/m.test(text))) return drop($, mine)
      mine.covered = covered
      mine.prefix = fingerprint(rows.slice(0, covered))
      mine.text = text
      mine.state = "ready"
      if (entry === mine) await keep($, mine)
      return
    }
    // Every row refused: no request was made, so the next step may try again.
    if (entry === mine) starts--
    await drop($, mine)
  })()
}

/** The conversation after an ahead compaction, or undefined when the summary no longer fits it. */
export function aheadMessages(mine, messages, point) {
  if (mine.state !== "ready" || messages.length < mine.covered) return undefined
  if (fingerprint(messages.slice(0, mine.covered)) !== mine.prefix) return undefined
  const tail = messages.slice(mine.covered)
  if (point > 0 && estimateTokens(tail) > point * MAX_TAIL_SHARE) return undefined
  return [{ role: "user", text: `${SUMMARY_PREFIX}\n\n${mine.text}\n\n${RESUME}`, toolUses: [] }, ...tail]
}

export function register(on) {
  on("turn.step", async function* ($, e, next) {
    if (e.agentId === undefined) {
      try { await noteSent($) } catch { /* the newest rows are tried instead */ }
    }
    const result = yield* next(e)
    if (e.agentId === undefined) {
      try { await maybeStart($, result?.usage) } catch { /* the compaction stays Claude Code's own */ }
    }
    return result
  })

  on("turn.complete", async ($, e, next) => {
    if (e.agentId === undefined && entry) {
      const { maxTurns } = await settings($)
      if (++entry.turns > maxTurns) await drop($, entry)
      else if (entry.state === "ready") await keep($, entry)
    }
    return next(e)
  })

  on("session.load", async ($, e, next) => {
    // A resumed process loads its session first: nothing of an earlier one is in memory, and its kept summary stays in the file.
    entry = undefined
    starts = 0
    sent = []
    return next(e)
  })

  on("session.compact", async ($, e, next) => {
    const own = e.agentId === undefined && (e.trigger === "auto" || (e.trigger === "manual" && plainCompact(e.instructions)))
    if (own) await restore($)
    const mine = entry
    let claude
    if (own && mine) {
      const { point } = await settings($)
      const fitting = () => (entry === mine ? aheadMessages(mine, e.messages, point) : undefined)
      if (mine.state === "writing") {
        await Promise.race([mine.done, $.clock.sleep(WAIT_ALONE_MS)])
        if (mine.state === "writing") {
          claude = Promise.resolve(next(e)).then((result) => ({ result }), (error) => ({ error }))
          await Promise.race([mine.done, claude])
        }
      }
      const messages = fitting()
      if (messages) {
        await reset($)
        return { messages }
      }
      await drop($, mine)
    }
    const settled = claude && (await claude)
    if (settled?.error) throw settled.error
    const result = settled ? settled.result : await next(e)
    if (e.agentId === undefined && e.trigger !== "precompute" && !result?.skip) await reset($)
    return result
  })
}
