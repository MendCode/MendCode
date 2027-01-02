# Memory

Use Memory to review what the agent remembers, approve proposals and control what reaches future prompts. Open `/memory` (`/mem`) to manage saved facts, Dream, extraction and sharing.

1. Open `/memory` (`/mem`). The page has nine tabs.
2. Switch with `tab`, `shift+tab` or `1`–`9`.
3. Press `esc` to go back to the chat.

| tab | shows |
|---|---|
| 1 Pending | proposals from the agent and Dream, waiting for you |
| 2 Saved | what the agent remembers |
| 3 Archived | memories set aside; they can be restored |
| 4 Dream | when Dream runs next, its budget, and its runs as a journal: what each one read, saved and left for you |
| 5 Graph | what MendCode knows, drawn in groups, with the links between memories |
| 6 Policies | what becomes of a proposal, per category |
| 7 Evolution | the Evolution mode and the skill and instruction suggestions it made |
| 8 Extraction | memory switches, caps, maintenance policy and durable post-turn jobs |
| 9 Sharing | scope consent, editable Markdown snapshots, imports and conflicts |

On narrow terminals (under 64 cells) the tab row shows only the numbers.

## Pending, Saved and Archived

**Pending opens one proposal at a time**, as the question it asks: *Remember this?* (`new`), *Change this memory?* (`update`, with the text it replaces and the new one) or *Stop using this memory?* (`archive`). Under it are the reason, the words it rests on, where it would apply and who proposed it. The rest of the list stays at one line per proposal. From 120 cells the open proposal has its own panel beside the list (`Proposal 2 of 5`); on a narrower page it opens inside the list, with long texts cut.

On Saved and Archived each row shows the memory's scope (`user`, `project` or `session`), `pinned` when it is, its category and whether an agent proposed it. From 120 cells a panel adds the whole text, where it came from, when the agent gets it and its evidence.

Use `/` to filter by text, category, scope, or the word `pinned`. The list includes the session-scope memories of the project (`memory.list` with `session: "all"`).

| key | tab | does |
|---|---|---|
| `a` / `x` | Pending | approve / reject |
| `A` / `X` | Pending | approve / reject every proposal the list shows (after a `/` filter, only those). Asks first: `y` or the same key confirms, anything else cancels |
| `x` | Saved | archive |
| `r` | Archived | restore |
| `e` | all | edit the text in the prompt (`enter` saves, `esc` cancels) |
| `p` | Saved | pin or unpin (`memory.update` with `pinned`); at most 20 per area, directory or session, and the daemon's refusal is shown |
| `c` | all | pick a category from the known list (`memory.categories`): `↑↓` or `1`–`9`, `enter` sets it (`memory.update` with `category`) |
| `s` | Saved | pick a scope: `user`, `project` (this directory) or `session` (this session) |
| `d` | all | delete (asks first) |

A key that does not apply (pinning a pending memory, say) says why in a notice instead of starting a filter.

**Changing the scope re-creates the memory.** The protocol has no scope edit, so `s` saves a copy in the new scope (`memory.add`, keeping the text, the category and the pin) and then deletes the old one. If the copy fails (for example the new scope already has 20 pinned), the old one stays. The memory gets a new id and **its graph links are lost**. Pending and archived memories cannot change scope: approve or restore them first.

## Dream tab

Dream reads recent sessions and proposes memories. Its proposals follow their category's [policy](#categories-and-policies): by default they land in Pending.

- The first row shows the daily time (set in `/setup`), the token budget (`dreamMaxTokens`, "default" when unset), how long until the next run where it fits, and how many proposals wait.
- Runs are listed by day, newest first, with their result and duration; a run made after a missed window is marked `recovered`.
- Under the list, the selected run says in a sentence what it read and what came of it, then its notes (or error), then each thing it noticed under **To review**, **Saved** or **Not kept**. The last row counts what it refused, the secrets it hid and the tokens it used.

### Read the safety report

`v` opens the selected run's **safety report**: the trigger, what it read (sessions, reused digests, memories shown, characters sent), what it proposed and what became of each proposal, what it refused and why, secrets redacted in the evidence and in proposals, the model calls with input and output tokens (`estimated` when the provider reported none), the budget used and whether it stopped the run, what Evolution did, and any failure.

`dream.list` carries the report of the newest five runs only; moving to an older run asks for its report once (`dream.list` with `runId`), and a run recorded before reports existed says so.

| key | does |
|---|---|
| `↑↓`, `jk` | select a run |
| `r` | run Dream now, like `/dream`. Nothing happens while a run is going |
| `b` | set the budget: type `60000`, `60k` or `1.5m` (1k to 2M), `enter` saves, an empty field goes back to the default, `esc` cancels. It is a `settings.set` of `dreamMaxTokens` |
| `v` | the full report: every session, proposal and refusal, scrolling with `↑↓` and `pgup`/`pgdn`; `v` or `esc` return to the list |
| `enter` | on a run that proposed memories, opens Pending |

A model call that fails because the provider cannot be reached (no connection, a stalled stream, a 5xx, a 429 that is not a quota limit) is tried up to three times, waiting 30 s and then 2 min between tries, on top of the short retries the call already has. Auth errors and other 4xx answers are not retried. If the last try fails, the run is recorded as failed with the number of tries, the open session shows `dream failed: …` once, and `memory status` carries a `dreamAlert` (when and why) until a later run succeeds or is skipped. Nothing is scheduled for this: the wait happens only inside a running Dream.

How a run works, its safety report, the token budget and missed-window recovery are in [dream.md](dream.md). What it learns from repeated corrections is in [evolution.md](evolution.md).

## Policies tab

Each row shows a category, its policy, its meaning and a note when the policy differs from the default. A line below says what the selected policy does to a proposal.

| Policy | Result |
|---|---|
| `auto` | Saved at once |
| `review` | Kept in Pending |
| `never` | Dropped |

What you save yourself is always saved. A proposal in which a secret was redacted always waits for review, whatever the policy says.

| key | does |
|---|---|
| `↑↓`, `jk` | select a category |
| `←→`, `hl`, `space`, `enter` | cycle the policy (`auto`, `review`, `never`) |
| `a`, `r`, `n` | set `auto`, `review` or `never` |
| `d` | back to the category's default |

Each change is one `memory.policy` command; the row follows the daemon's reply.

## Evolution tab

The top row is the `evolution` setting (`off`, `observe`, `suggest`, `auto-safe`) with a line on what the mode does, then what Evolution has seen in this project (`evolution.list`: corrections, preferences and how many recur). Below are its skill and instruction suggestions, newest first, with the selected one's description and content. Memory proposals it makes appear in Pending, not here.

| key | does |
|---|---|
| `←→`, `hl`, `m` | previous or next mode (`settings.set` of `evolution`) |
| `↑↓`, `jk` | select a suggestion |
| `a` | accept a pending suggestion (`evolution.resolve`): a skill is written to `.mendcode/skills/<name>/SKILL.md` and the path is shown; an instruction is only marked accepted and its text stays in the suggestion |
| `x` | reject a pending suggestion |

The list refreshes when a Dream run ends.

## Extraction tab

↑↓ selects a setting or job. Enter toggles a switch, cycles maintenance (`disabled`, `preview`, `auto-consolidate`), or edits a numeric cap; Enter saves and Esc cancels numeric editing. `r` retries a selected failed/skipped job, otherwise refreshes. Hints stay in the header; shared bordered panels fill larger terminals and compact terminals show the focused column.

### Switches

Settings are independent: `memoryEnabled` gates generated proposals and retrieval; `memoryUse` gates prompt injection; `memoryGenerate` enables post-turn extraction; `memoryRequireApproval` forces extraction proposals into Pending.

Without a tier that fills them, prompt use and generation default off and approval defaults on (see [Memory by tier](#memory-by-tier): balanced and full fill the switches you never set, minimalist fills none). The v2 enabled switch retains its existing default on.

Category `never` still drops proposals, `review` still requires review, and secrets always require review. Manual additions remain explicit user actions.

### Caps and project overrides

`memoryMaxPromptTokens` defaults to 10 000 (estimated at four characters per token, including wrapper); `memoryMaxEntries` defaults to 50 and `memoryProjectMaxEntries` to 3 when no tier fills them (balanced fills 50 and 10, full fills 100 and 20; see [Memory by tier](#memory-by-tier)). `mendcode docs memory`, the memory tool's `status`, the memory assistant and the Extraction tab show these effective values, with where each came from (set, tier or default). These cap generated proposals and prompt retrieval; manual facts are retained. Pinned facts obey the configured overall prompt cap.

`memoryGlobalCompactionMaxEntries` (default 50) is the user-scope entry cap for the memory preview taken after a compaction, where `memoryMaxEntries` applies to an ordinary request.

`memoryProjects` holds per-project overrides keyed by the project's absolute directory (the same `memory*` keys); the memory control commands write it when called with the project scope, and it wins over the global value for that project.

`/remember [--user] <text>` saves one fact at once (this project, or every project with `--user`) without a proposal; it answers `remembered (this project)` or the error.

### When extraction runs

MendCode does not call a model after every turn. It reviews a session's memory at checkpoints, from the stored events, so the review is the same for every engine (native, Claude Code, Codex, pi, ACP agents):

| checkpoint | when |
|---|---|
| turns | after every N substantive user turns since the last review (`memoryReviewEveryTurns`: 10 in balanced, 6 in full) |
| idle | the session has been quiet for `memoryReviewIdleMinutes` (default 10) with unreviewed turns |
| compaction | just before the session's history is compacted |

A review is one redacted digest (at most 3 000 characters, no tool or reasoning output) of the turns since the last review: every message you wrote in them, each shortened only as much as the budget needs (start and end kept), and the agent's answer of each turn in what is left. Notices MendCode writes on your side of the chat, sub-agent briefs and shell commands are left out. Each session has one review slot: a review still waiting is replaced by a newer one that also covers its turns, and a checkpoint that arrives while a review runs is made again when it ends. Greetings and acknowledgements without a tool call are not substantive. With fewer than two substantive unreviewed turns nothing is sent.

Automatic proposals use the same folder rules as scheduled Dream runs. They require a full Git checkout and skip temporary or missing folders, linked worktrees, tool-created clones, the data directory, and hidden or sensitive folders. You can still save a memory or run Dream manually there. Child and task sessions, loop, workflow and PR review sessions, and scripted runs are never reviewed.

A daily cap (`memoryReviewDailyCap`: 12 in balanced, 30 in full, `0` stops automatic extraction) bounds the calls in 24 hours. Turns reviewed or skipped are not carried over: a capped review is dropped. Saving a fact yourself (`/remember`, the `memory` tool, "remember this") is immediate and never waits for a checkpoint.

The checkpoints' state survives a restart: each session with unreviewed turns keeps one small row (turn count, where the unreviewed turns start, the range of a review still waiting), rewritten in place and deleted once reviewed. After a restart those turns are still reviewed (their idle checkpoint is armed again on the daemon's first memory activity) and reviewed turns are never sent again. Rows of sessions quiet for 14 days are dropped, and at most 512 are kept.

### Review record

Every review job and every skip except "too little to review yet" leaves one row (`memory.extraction.list` returns the newest in `reviews`): when, session, folder, trigger (`turns`, `idle`, `compaction`, `retry`), substantive turns covered, extractor calls made, proposals made, `ran`, `failed` or `skipped`, and the reason for a skip (`daily cap`, `generation disabled`, `empty digest`). Ineligible sessions (temp, missing or worktree folders, child, task, loop, workflow and review sessions, scripted runs) write nothing: the same reply counts them per reason (`ineligible`) since the daemon started. The table keeps the newest 300 rows, so yield per call (`proposed` over `calls`) can be checked later without growing.

### Post-turn jobs

A review is one durable job per session. One worker persists queued/running/completed/skipped/failed state, attempts and retry deadlines, with 128 pending jobs retained; a job that finished leaves no row, and only the newest 20 failed or skipped ones stay to be retried.

Automatic review skips objectives and progress reports. Each proposed fact needs a quote from a user message in the reviewed exchange. The quote is checked, not saved. You can still save objectives yourself or import notes explicitly. A rule that reverses a saved rule waits in Pending as an update, even with automatic approval, a Today accept rule or nightly consolidation.

A call times out after 45 seconds, retries twice with backoff, and never applies a late result after timeout or shutdown.

Restart recovers interrupted jobs; settlement writes proposals and completion in one transaction. Disabling generation while a call runs discards its result. Without an extractor, jobs remain queued with a reason.

The native daemon uses the tool-free `memoryExtractor` role (fallback `small`, then the main model's cheaper peer such as Luna for Sol, then main; titles, summaries and Dream follow the same rule, from the session's own model when the daemon runs it); execution needs a configured provider. `memory.extraction.list/retry` and client `extractions(directory)` expose jobs without digest text.

### Pending that nobody decides

Maintenance after each turn checks Pending across all projects, even those you haven't reopened. Set `memoryPendingDays` globally or per project (whole days from 0 to 365, default 14). A project with memory off or a limit of `0` keeps its proposals. User-scope proposals use the global settings.

An agent proposal moves to Archived only when its age since creation exceeds the limit. You can restore it from there. A pending Dream revision (update or archive) is dropped instead, leaving the original intact. Proposals you wrote, pinned entries and assistant drafts never expire.

### Repeated proposals

A proposal whose text matches a memory you already have is not proposed again. Case, spacing, punctuation and accents are ignored, the user and project scopes are compared together, and archived memories count: something you rejected or Dream archived stays archived until you restore it.

### Where a memory came from

A memory made by the agent, the post-turn extractor or Dream records the session and the engine behind it (`originSessionId`, `originEngine`: `native`, `claude`, `codex`, `pi`, `acp:<agent>` or `dream`) in its details, so you can tell a Claude Code origin from a native one. Memories you add yourself carry none.

### Extraction calls

A turn that only greets or acknowledges ("hi", "thanks", "ok") and calls no tool does not count toward a review. Digests are cut on a character boundary so a request is never malformed. A call that failed without a reply is a failed job (shown in Extraction), not a call in the usage totals.

### Duplicate maintenance

Maintenance defaults disabled. Preview reports exact generated duplicates (text compared without case, spacing or punctuation) within the same area/scope/project/session. Auto-consolidate archives these duplicates after a completed turn or extraction; user-authored, pinned and revision entries are protected.

Maintenance stays deterministic and never calls a model; scored and semantic consolidation of pending proposals belongs to [Dream](dream.md) (`memoryConsolidator` role). Sharing is a local, explicit-consent flow described below. Codex import remains outside the local extraction worker.

## What the agent sees

With `memoryUse` on, the native engine selects memories for your prompt from your area, project and session. The `<mendcode_memory>` block starts with your [profile](#your-profile) when available. The remaining entries compete for space within the retrieval budget (6 000 characters by default) and the configured token and entry caps:

1. **Pinned** memories, always, newest first. They may use up to three times the relevance budget, but remain bounded by the configured overall prompt cap.
2. Memories that **match the prompt** or are linked to one that does, best first. A match is any distinctive word of the prompt found in a memory's text or category (full-text search; stop words and words under three letters are ignored).
3. Your user-scope `constraints`, newest first, even without a match (up to 1 200 characters of the remaining space).

With a prompt, unrelated notes do not fill spare space. Without a prompt, other unmatched memories may take up to a quarter of the budget, at most 1 500 characters.

A previously selected memory can stay for three more turns without a new match. Tool calls within one answer do not use up those turns. Entries that stay keep their order to preserve the prompt cache.

The score of a memory is its match, its recency (half-life of 30 days), its links to matches, a small lift for `preferences`, `constraints` and `security` and for the session's own memories, minus a penalty when another saved memory *supersedes* it. A memory already shown earlier in the session gets a lift too, so the prompt changes only when the ranking clearly does (this keeps the provider's prompt cache useful). When the block leaves memories out it says how many and points to `memory_graph` search.

### Your profile

With at least 6 eligible unpinned user memories, [Dream](dream.md#when-dream-updates-your-profile) can write a short **profile** for your area. It combines those memories into at most 16 standing rules (1 300 characters) that apply across the area's projects, such as the language to answer in.

Dream updates the profile in the same model call as the rest of the run, only when an eligible user memory was added or changed. The profile records the date and the source ids for each rule. Pinned memories are never folded.

The profile leads the `<mendcode_memory>` block (lines marked `[user/profile]`, about 400 tokens at most), whatever the prompt says. Only whole rules fit. A rule left out for lack of room does not hide its source memories.

With a profile, the regular budget is 3 600 characters **including the profile**, instead of 6 000. Your personal PR reviewer reads the profile first too; the repository's global reviewer never does.

Each memory folded for the first time gets a pending **archive** with the reason `consolidated into profile`, decided like any other Dream revision. A memory the profile left out stays in the block on its own. The profile is one row per area in the store (`memory-profile:user:<area>` in `meta`); `store.memoryProfiles.read(area)` returns it.

A rule lasts as long as its memories: when you edit, move, archive or delete one, on this machine or another one that syncs, the rule is dropped and the other memories it had folded away are saved again, so the next prompt carries what you have now. Dream writes the rule again on its next run. An archive Dream proposed for a rule that is gone is dropped too.

### Every engine, the same recall

The native engine ranks memories against your prompt. External engines get a block chosen without the prompt when their process or session starts. Where available, the `memory` tool can search beyond that block. A scripted run with memory disabled gets none.

| engine | block | tool |
|---|---|---|
| native | in the system prompt, ranked per request with a stable order | yes |
| Claude Code | appended to the system text its process starts with (fixed for that process) | yes, through MendCode's tool bridge |
| Codex | appended to the system text of the turn's process | yes, through the bridge |
| pi | appended with `--append-system-prompt` when its process starts (fixed for that process) | yes, through the bridge with `harness_tools` on |
| ACP agents | leads the first prompt of a new agent session; a resumed agent session already holds it | only agents that take HTTP MCP servers |

Reviews do not depend on the engine: they read the daemon's stored events. They need the daemon's own extractor model (the native daemon).

## Memory by tier

| tier | memory |
|---|---|
| minimalist | Exactly the switches you set. Nothing is injected, extracted or consolidated until you turn it on; no review runs and no hidden call is made |
| balanced | `memory_auto` fills the switches you never set: facts reach prompts and a selective review per session proposes new ones into Pending (approval stays on). Caps are 10 project and 50 total entries; a review every 10 substantive turns, at most 12 extractor calls a day. Dream and consolidation are not changed |
| full | `memory_auto` also keeps decisions and the rules your corrections and complaints show, never the state of the work (with scores), saves proposals without a per-item approval, Dream consolidates Pending every night and archives duplicates, and the caps are 20 project and 100 total entries; a review every 6 substantive turns, at most 30 calls a day. `resume_context` adds a note of at most 1 800 characters to the system prompt of a new chat |

### The daily tidy

While memory is in use, in any tier, the daemon tidies it once a day with no model call and nothing to set up, first five minutes after it starts. Memories saved by earlier versions are included:

- An agent memory that another of the same scope, project and category says in full (every word, the same numbers, the same things forbidden) is archived and can be restored. Yours and pinned ones are never touched. Repeats in other words need judgement and are left to [Dream](dream.md).
- A memory without links is tied to those about the same topic.

With `memoryRequireApproval` set to `true`, or `memoryMaintenance` set to `disabled` or `preview`, it only adds links.

### What a tier changes

Changing tier never deletes, archives or edits a saved memory or a pending proposal; it only changes what is filled in for the switches you never set.

A switch present in your settings (global or project) always wins over the tier. `/tier memory_auto off` and `/tier resume_context off` turn either one off. `memoryReviewEveryTurns`, `memoryReviewIdleMinutes` and `memoryReviewDailyCap` set the review cadence in any tier.

Nightly consolidation in full saves a Pending proposal when its scores pass the gates (confidence ≥ .9, durability ≥ .85, change risk ≤ .2, low sensitivity) and its category is commands, stack, constraints, conventions, preferences, architecture, objective or release. A proposal that needs a person (other categories, redacted or sensitive text, revisions of user or pinned facts) stays in Pending instead of being archived. A proposal below the score gates or already remembered is archived and can be restored.

The resume note (part of the system prompt, next to the memory block; nothing is stored in the session) lists the newest sessions of this project (three) and of other projects in the last 7 days (three), each as its goal and where it stopped, from the session's recap when one exists, otherwise from its digest. It is built once per session and kept in the daemon's memory, so every request carries the same text and the cached prompt prefix holds; after a daemon restart a chat that already has turns drops it (one cache miss).

## Scopes

| scope | visible to | removed |
|---|---|---|
| `user` | every project of one [area](areas.md) | with the memory |
| `project` | one directory | with the memory |
| `session` | one session only; never injected or listed anywhere else | with the session |

`memory.list` and `memory.search` show session memories only when asked: `session` is one session's id, or `all` for management views. Dream and the graph do not read them. You create one with `memory.add` and `sessionId`; the agent does with `remember` and scope `session`.

A memory the agent wants for every project (`user`) needs your word that it lasts: "always", "from now on", "remember", "I prefer" and the like, in English or Spanish, in your last two messages. Without it, or when you say it is only for now, MendCode keeps the memory in that chat and tells the agent so. `/remember --user` and what you approve in Pending are not affected.

### Changing a memory's scope

`memory.update` with `scope` moves a memory to another scope **without losing it**: it keeps its id, text, category, status, pin and every graph link, so nothing around it breaks.

| moving to | also send | the memory becomes |
|---|---|---|
| `project` | `directory` | that project's (from another project too) |
| `session` | `sessionId` of an existing session | that session's, with the session's project as its directory |
| `user` | nothing | your memory for the area it came from (a project or session memory takes the area of its folder) |

A pending Dream revision (update/archive) cannot change scope, and a pinned memory only moves where the pin cap (20) has room. The move and any `text`/`category`/`pinned` in the same command are checked together and applied only if all are valid. `memory.update` without `scope` behaves as before.

## Pinned

A saved memory can be pinned (`memory.update` with `pinned`, or `memory.add` with `pinned`). Pinned memories are injected whatever the prompt says. At most **20** per area (user scope), directory (project) or session. Only saved memories can be pinned; archiving or returning a memory to review unpins it.

## Categories and policies

An entry's category is stored as text. These ones are known (`memory.categories`; unknown or empty ones count as `other`; case and v1's `project.` / `user.` prefixes are ignored). A model's write (`memory` add/update/propose, `remember`) must name a known one: a near miss that means exactly one id (`category conventions`, `command`) is stored as that id, and anything else fails with the list so the model can call again:

| category | for | default policy |
|---|---|---|
| `commands` | recurring commands, validation gates | review |
| `conventions` | code style, naming, workflow rules | review |
| `preferences` | how you like to work and be answered | review |
| `architecture` | module boundaries, data flow, services | review |
| `stack` | frameworks, runtimes, package managers | review |
| `release` | versioning, changelog, branch rules | review |
| `constraints` | permanent constraints, ownership rules | review |
| `security` | secret handling, permission rules | review |
| `objective` | stable product purpose | review |
| `other` | anything else | review |
| `volatile` | one-off or temporary details | never |

The **policy** says what becomes of a memory the agent, Dream or Evolution proposes in that category (`memory.policy` sets it; the setting is `memoryPolicies`, and a category set back to its default is removed from it):

| policy | proposal is |
|---|---|
| `review` | kept as Pending (what happened before) |
| `auto` | saved directly |
| `never` | dropped |

Two safeguards hold whatever the policy: a proposal in which a secret was redacted always waits for review, and what *you* add is always saved. Evolution's `suggest` mode only ever sends proposals to review.

## Memory for packages

A package, such as an autopilot that learns from its runs, reads and adds to the memory MendCode already keeps; it does not keep a second store. There are two calls, both as protocol commands (`memory.recall`, `memory.contribute`, with `client.memoryRecall` and `client.memoryContribute`), as `api.memory` in a daemon extension, and as `mendcode memory recall` and `mendcode memory contribute`.

| call | does | class for a session's shell |
|---|---|---|
| `recall` | The saved memories that apply to a task, best first, each with the reason it was picked, within a token budget | open (its own project only) |
| `contribute` | Proposes a learning; it is always Pending | capped (its own session only) |

**Recall.** The input is the project directory, an optional `task` (up to 2,000 characters) and `budgetTokens` (1 to 8,000, default 1,500; never above `memoryMaxPromptTokens`). It reads the project's saved memories and your profile's user memories, puts the rules of your [profile](#your-profile) first in place of the memories they fold, ranks the rest with the same retrieval a prompt uses (full-text match, recency, links, pins), redacts secrets, and stops at the budget, which counts each memory's text and reason. Each answer entry has `memoryId`, `scope`, `category`, `text`, `pinned` and `reason` (`matches the task (2 of 5)`, `pinned by the user`, `linked to a memory that matches the task`, `standing rule of the user`, `recent...`); `omitted` counts the applicable memories left out. Without a task only a small share of unmatched memories comes back, as in a prompt. It never writes, and answers nothing when `memoryEnabled` is off.

**Contribute.** The input is `package` (its name), `text` (up to 2,000 characters), `evidence` (up to 500), `confidence` (0 to 1) and optionally `scope` (`project`, the default, or `user`) and `category`, for a session. The learning is stored Pending with `package`, the session, the evidence and the confidence on it, so the Pending list shows where it came from; you approve or reject it like any proposal. Secrets are redacted. The same duplicate check as every other proposal applies: a repeat of a saved, pending or archived memory, or a near copy of one, answers `duplicate` with the existing id and adds nothing. A session may add 10, and a package may have 30 waiting in a project; past that the answer is `refused` with `session-limit` or `package-limit`. Dream's consolidation treats these proposals like any other Pending one.

An extension's name is the package name on its proposals; it cannot pass another. In a session's shell the proposal is for that session's own project.

```ts
export default { name: "example-package", daemon(api) {
  api.registerCommand({ name: "learn", description: "propose what the last run taught", run: async (_args, { sessionId }) => {
    const known = await api.memory.recall(sessionId, { task: "how this project runs its tests", budgetTokens: 600 })
    if (known.ok && known.memories.length) api.log("info", known.memories.map((entry) => `${entry.text} (${entry.reason})`).join("\n"))
    const sent = await api.memory.contribute(sessionId, { text: "Integration tests need the local database running", evidence: "failed twice without it", confidence: 0.7, category: "commands" })
    return { notice: sent.ok ? sent.outcome : sent.error }
  } })
} }
```

From a script: `mendcode memory recall "release steps" --budget 800` and `mendcode memory contribute "Run the linter first" --package example-package --session <id> --evidence "seen twice" --confidence 0.6`.

## Protocol

`mendcode memory status` and `mendcode memory preview` are read-only and also work from a session's shell (its own project only); the `memory` tool's `preview` action shows the same block. The [automation memory commands](automation.md#memory-control-plane) expose status, retrieval preview, editing, deletion, proposals, Codex import, resolution, index rebuilding and scoped configuration.

Codex `--apply` creates Pending user proposals, visible here with `codex-import` tags; approval is a separate action. Ordinary and imported revisions capture their target's full revision at creation, so later edits, moves or metadata changes invalidate approval.

| command | does |
|---|---|
| `memory.list`, `memory.search` | as before, plus `session` |
| `memory.add` | `scope: "session"` with `sessionId`; `pinned` |
| `memory.update` | `pinned`; `scope` (+ `directory` or `sessionId`) moves it keeping id and links |
| `memory.categories` | `{ categories }`: id, label, description, `defaultPolicy`, `policy` |
| `memory.policy` | sets one category's policy; `{ categories }` |
| `dream.list` | `{ runs }` with `trigger` and (newest five) `report`; `runId` returns one run |
| `evolution.list`, `evolution.resolve` | see [evolution.md](evolution.md) |

Entries carry `pinned` (absent = not pinned) and, for session scope, `sessionId`.

## Memory graph

Saved memories can be linked to each other. The links make a graph that the agent reads with the `memory_graph` tool and that you see in the **Graph** tab.

A memory gets its first links on its own, with no model call: when it is saved, it is tied as `related` to the one or two closest memories about the same topic, and each finished Dream run does the same for saved memories that still have none. One that is close to no other stays alone. Dream, the agent and you can add more.

## Links

| kind | direction | meaning |
|---|---|---|
| `related` | both ways | on the same subject |
| `conflicts` | both ways | cannot both be true; one should be edited or archived |
| `supports` | from → to | the first backs up the second |
| `supersedes` | from → to | the first replaces the second |

- Only **saved** memories can be linked. Pending or archived ones cannot.
- A memory has at most 16 links. A pair has at most one link: linking it again replaces the kind.
- Deleting a memory removes its links. Archiving keeps them, but archived memories are not in the graph.
- Every archive records a short reason (up to 200 characters; `memory.update` with `status: "archived"` needs `reason`, and the store refuses an archive without one). Memories archived before this stay without one.
- Replacing a memory writes a `supersedes` link on its own: accepting a Dream `update` keeps the memory, archives a copy of the replaced text and links the kept memory to it; a consolidation or maintenance merge links the canonical memory to the archived duplicate. A Dream `archive` of a repeat links the memory that stays to it when it is merged; any other `archive` has no replacement, so it only records the reason.
- The graph follows [areas](areas.md). Project memories of the directory and user memories of its area are nodes; another area's user memories are not.

## Health

The first row of the Graph tab and the tool's `overview` show the graph's state:

- `empty`: nothing is saved;
- `disconnected`: nothing is linked;
- `partial`: some memories have no links;
- `connected`: every memory has at least one link.

The row also counts isolated memories and conflicts. A conflict turns it red.

## Graph tab

`/memory`, then `5` or `tab` until **Graph**.

| key | does |
|---|---|
| arrows, `hjkl` | move to the nearest memory in that direction; in the text form, `↑↓` walk the list and `←→` the groups |
| `enter`, `f` | switch between the whole graph and the view around the selected memory |
| `m` | mark the selected memory |
| `c` | link the marked memory to the selected one (`related`) |
| `x` | unlink the marked memory from the selected one |
| `1`–`4`, `tab` | other tabs |
| `esc` | back to the chat |

The page has the same header as `/changes` (`Memory · dir …`, the keys on the right, the counts under it) and two titled boxes: **Graph** (the health row, the canvas and a legend) and **Memory** (the selected memory's text, when the agent gets it, where it came from, its scope, category, area and project, then its links and its evidence). Links read as sentences from that memory: `supported by`, `conflicts with`, `superseded by`. On a narrow terminal the Memory box goes under the graph, and on a small one it shrinks to a line under it.

The tab opens on the whole graph. Each category is a group: its name with the number of memories, and the memories around it, joined to the name by dotted lines that are only drawn, never saved. Memories about you (`user` scope) have their own group, **About you**, when the project has memories too. The memories linked to the selected one stand out and the rest step back. `enter` puts the selected memory in the middle with only its links, each named on its line; a memory without links shows its group.

The canvas draws each link as a braille line: dotted for `related`, solid with an arrow for `supports` and `supersedes`, dashed for `conflicts`. A memory's dot takes the color of its category (the legend under the canvas names them), and the selected one is `◉`. With `MENDCODE_GLYPHS=ascii` the canvas is plain characters.

Where the canvas would be under 46 cells wide or 8 rows tall, the tab shows the same graph as text: the memories listed under their groups, the selected one open with its links. `enter` shows that memory alone, with its use and origin.

The view shows up to 200 memories, the most linked first.

## Agent tool

`memory` exposes `status`, `preview`, `categories`, `list`, `search`, `context`, `add`, `update`, `delete` and `propose` through the daemon's `memory.model` command. `preview` takes an optional `query`. It shows the prompt block without changing what a live session remembers.

Read actions use read permission. Writes follow [memory consent](#memory-consent-and-notices); the native tool treats `propose` as `add`. Read-only peers cannot invoke `memory.model`.

`global` is the area's user scope. Graph `workspace`/`group-view` facts keep that classification in metadata and belong to this project; they do not grant access to other areas.

`memory_graph` exposes `overview`, `search`, `upsert_fact`, `link` and `validate`. Upsert preserves the id and links on edits and explicit scope moves; links default to `related`, with the existing 16-link cap. Validation reports integrity separately from disconnected/isolated health. Tags, multiple category ids, evidence, confidence and sensitivity persist with memories; search includes tags and secondary categories. High-sensitivity entries are excluded from Markdown sharing. Automatic extraction can still run after these tools; normalized duplicates are skipped before writing.

### Memory assistant

Press `t` in Memory to open its assistant. The selected project, tab, category and memory focus its answer; the current project's and area's memory remain available.

Enter asks; PgUp/PgDn scroll, Ctrl+R opens Pending, Ctrl+X cancels, Ctrl+L clears history, and Esc returns to Memory. Ctrl+N sets the chat aside in the archive and starts a new one; Ctrl+O lists archived chats (↑↓ select, Enter restores it and archives the live chat if it has messages, x forgets it, Esc closes).

The prompt's main draft is preserved. Compact terminals use one column; larger ones show conversation and Selection/Pending in shared bordered panels. Hints stay in the header.

History lives at `<dataDir>/memory-assistant/<area-project-hash>.json`, separate from `/btw`, the main event log and engine history. It survives restart; interrupted calls are marked. Questions, context and answers are redacted and bounded. Clear/cancel discard late completions and their actions.

Archived chats live in a `.archive` folder beside that file (private files, newest 20 kept per area and project, same redaction as the live thread); clear still discards without archiving.

Commands: `memory.assistant.get/send/clear/cancel/archive` (`archive` takes `action: archive|list|restore|delete` and an `archiveId`); client helpers: `memoryModel`, `memoryAssistant`, `memoryAssistantArchive`. These commands are not available to read-only peers.

The tool-free completion uses the `memoryAssistant` model role, falling back to `memoryExtractor`, `small`, then main. No provider means a visible refusal.

Responses can draft pending facts, edits, deletes, scope/category moves, graph facts and links; approval applies supported actions, rejection removes the draft. Control drafts are applied only on your approval, after validation, and stay pending with the reason when they cannot be:

| Action | Fields | Approval does |
|---|---|---|
| `propose-policy` | `categoryID` + `policy` (auto, review, never) and/or `settings` | sets that category's policy; `settings` may carry `memoryUse`, `memoryGenerate`, `memoryMaintenance`, `dreamConsolidationPolicy` only (approval and enable switches are out of reach) |
| `edit-category` | `categoryID`, `policy` | same category policy change |
| `delete-category` | `categoryID` | resets the category to its built-in policy |
| `dream-service-start` | `dreamAt` (`HH:MM`, or the first time in the text) | sets the daily Dream time, which arms the integrated schedule |
| `dream-dry-run` | none | starts one Dream pass in `preview`: everything it proposes waits in Pending, nothing is applied or consolidated |
| `create-category` | none | refused when drafted: v2 keeps its fixed category list (decision: custom categories would change what Dream, policies and retrieval know about categories; not done without a user decision) |

Dream windows (start and end) are not modelled: v2 runs once a day at one time. Live-provider verification requires a configured external service; tests use a fake completion.


## Workspaces and Markdown sharing

### Choose a project

`w` opens the project browser from any memory tab (outside text editing). ↑↓ selects Current project, User memories, All projects or a recorded project; Enter loads it and Esc cancels.

Projects come from v2's persisted sessions and memories, with origin, parent group, area, status counts and manual/agent counts. No filesystem discovery or v1 data reads occur.

All projects merges memory lists and graph nodes within the active area; user memories appear once. Project selection also scopes Dream and Evolution without changing the chat session. Reports show omitted entries when the 200-entry limit is reached.

### Enable and review sharing

Sharing (`9`) uses `s` for project/user scope, `e` to enable, `d` to disable, `o` to export and `i` to import; ↑↓/PgUp/PgDn scroll results.

Enabling requires typing `ENABLE PROJECT` or `ENABLE USER` in the page. Errors, skipped ids and conflict reasons stay in the result panel. Imported changes appear as update diffs in Pending; `a` approves and `x` rejects.

### Snapshot safeguards

The daemon writes bounded private snapshots and an index under `<dataDir>/memory-sharing/<scope>-<identity>/`. Sharing is off by default for each project/area.

Only saved non-session entries without detected secrets or redaction markers are exported; security-category and high-sensitivity entries are excluded.

Files are capped at 32 KiB, the inventory at 200. Disable and file deletion keep internal memories and exported files intact. External edits to a snapshot or index are never silently overwritten.

The metadata header identifies the v2 origin and exact internal revision. Import validates it and creates a durable, deduplicated manual-review proposal; category auto policies never bypass approval.

Approval compares the original revision again and rejects stale edits, preserving ids, pins and graph links.

Symlinks, non-regular/oversized files, malformed metadata, changed origins and secrets are refused visibly. Accepted edits can be re-exported to refresh their revision.

Commands: `memory.workspaces`, `memory.browse` (`project | user | all`), `memory.sharing.status/configure/export/import`. Only workspaces, browse and sharing status are read-only. Typed client helpers: `memoryWorkspaces`, `browseMemory`, `sharingStatus`.

### Import v1 memories

These snapshots use the explicit `mendcode-v2` format (header version 2) and v2 revisions; v2 never writes into a v1 sharing
folder. To bring v1's memories over, point `mendcode memory import-v1 --from <v1 sharing folder>` at a folder v1's sharing
export wrote (one `<id>.md` per memory, header `<!-- mendcode-memory {"version":1,…} -->`). Without `--apply` it only lists
what it found; with it each memory becomes a pending proposal tagged `v1-import` (v1 `global` → user, `project` → the
current project), for you to approve in Pending like any other. No model reads them (each file is one memory already). A
file that is a link, not a regular file, over 32 KB, without a valid v1 header, with a detected credential, or whose text
is already in memory (any status, case and spacing ignored) is skipped with that reason; at most 50 per run
(`--max-proposals`). v1's folder is only read, never named implicitly.
## Memory consent and notices

Memory consent and management are available in every tier.

In default approval mode, an explicit current request such as “me llamo Nora recuerda eso” or “my name is Nora, remember that” authorizes one matching fact. Ambiguous paraphrases still ask.

Consent never extends to later turns, another fact, a sub-agent, expanded context or a synthetic notice; deny rules and plan mode still apply.

This shortcut applies in `ask` mode to one new fact, not an edit by id. A request to translate text, an example, a fenced code block or a negated “remember” does not count as consent.

The **full tier** defaults `memoryRequireApproval` to `false` when `memory_auto` is on. **Full access** is a separate permission mode and does not turn that setting off. An explicit project setting takes precedence over the global setting.

Model-initiated writes use a **Save to memory?** card with plain fact text and muted scope/category chips: Save, Save and don't ask for memory again, Edit text, Reject.

`Require approval` applies to memory even in full-access mode. The second option turns off `memoryRequireApproval` for future memory writes only.

Editing saves the edited text directly. Read operations do not ask for write approval.

Approved native `remember` and `memory propose` writes save directly rather than creating a second Pending review; after-turn extraction retains its independent review policy.

### What a memory write says

Every write says what it wrote, never just "Memory saved":

- **Transcript.** One muted row per write: `Memory  saved · project · "<first 60 characters>…"`, or `updated` or `removed`. A save's row ends with a muted `/memory undo` hint at its right edge (the text is cut, the hint stays whole). Click it (or `ctrl+o`) to open the whole text. Rows for extractor saves read the same. When the write belongs to the session on screen, this row is the notice and no toast is shown.
- **Toast.** Only when the write is not visible in the current transcript (an extractor or Dream save for another session, or a page open). The daemon's `memory.changed` event carries `scope`, `status` and `text` (flattened, 200 characters), so the toast is one line: `Memory saved · project · "<first 60 characters>…" · /memory undo`. `Memory updated` and `Memory removed` carry the same detail. If the transcript row for the same write arrives while the toast is up, the toast gives way to it. A proposal that waits for review, a link, an archived memory or an event from an older daemon shows no toast.
- **Undo.** `/memory undo` deletes the newest memory this session saved (its row names it); run again, it reaches the one before. Edits and removals are not undone; `/memory` lists, edits and deletes anything.

A short toast is one line laid over the prompt's top rule (the transcript gives no row up; the minimal view, without a rule, shows it as a row above the prompt), and the `/memory undo` hint is kept whole there. This holds for every short toast (draft saved, copied, release notices), never a multi-row box. A boxed toast is only for a message that needs more than one line (an error with detail): in the chat it goes top-right, below the top bar and the pinned prompt, in the first place where every cell under it (and one around it) is empty, and with no such place it falls back to the notice row. Pages without a transcript keep the top-right box. Every toast uses the same path.

### What the model is told to save

The `remember`, `memory` and `memory_graph` descriptions say to save only durable facts and standing preferences the user stated (remember, always, from now on, I prefer), corrections that apply to later work and project facts the repo does not show; never secrets, this request's content or format, or task status; and when unsure, not to.

The after-turn extractor prompt (`packages/daemon/prompts/memory-extract.md`) carries the same criteria and says a one-off request is not a preference.

These are prompt-only. There is no separate "memory section" in the system prompt: the descriptions are the guidance.

Enforced in code: with `memoryRequireApproval` off (the "don't ask again" answer), a model save whose text restates the current user message (at least half of its distinctive words, and three of them, already in the message, and no standing marker such as remember, always, from now on, siempre, recuerda in it) is not saved silently. It shows the usual **Save to memory?** card with `Restates this request`.

The same check sends an extractor fact to Pending. An explicit "remember X" in the message keeps its immediate, dialog-free save.

A paraphrase with less overlap, or in another language, is not caught.

The agent's own saves are held to the same check: one that says nearly the same as a saved memory of that scope returns the saved one, and the agent is told to update it if it has something new.

Duplicate writes do not announce success. After-turn extraction deduplicates case, Unicode normalization and whitespace against visible retained facts, even when the model used a memory tool; unrelated extracted facts remain eligible.

Extraction separates memory enablement, after-turn generation, extractor configuration, queued/running count, last executed job and last error.

**Maintenance: disabled** refers only to duplicate maintenance. Saved supports `e` to edit (Enter saves, Esc cancels) and `d` then `d`/`y` to delete; another key cancels deletion.

Memory commands, approval edits and persistent consent changes are local-only and cannot resolve an unrelated request. Remote turns exclude native memory tools; memory commands are absent from the read-only peer allowlist.
