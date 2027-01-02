# Load watch

Several chats can start builds, tests and measurements at the same time, more than the computer can run. While chats work,
MendCode watches the machine and keeps it usable. Nothing waits in a queue, and no command is stopped or refused.

## What it does

| When | What happens |
|---|---|
| Processor short, or the computer hot | The chats' heavy commands get a lower priority (`nice` 10): the system and your other programs go first, and the commands still use every core that is free |
| Processor, memory, disk or temperature at the limit | Each chat's agent gets one line on its next tool result (a Claude Code agent: on its next shell or file edit), at most every 15 minutes: keep working, run heavy commands one at a time |
| One of them severe, or the processor slowed down by heat | One line above the prompt of every local terminal: what is short and what uses the most. It goes away when the machine recovers |

The line above the prompt looks like this:

```text
computer overloaded (load 46 on 14 cores) · most used by «Fix the parser» (tsc)
```

What uses the most may also be a program no chat started; then only its name is shown.

## When a machine counts as overloaded

| Reading | Limit | Severe |
|---|---|---|
| Processor | One-minute load of 1.5 per core with under 10% idle | 3 per core |
| Memory, macOS | The system's pressure level: warning | Critical |
| Memory, Linux | Under 10% available and tasks stalled 10% of the time | All tasks stalled 10% of the time |
| Temperature, macOS | The system's thermal pressure: heavy | Trapping |
| Disk of the data directory | | Under 5 GB free, or under 5% on a small disk |

A limit must hold for two readings in a row, 10 seconds apart; a severe one too, before the line above the prompt shows. It is left only well below where it was entered, so the line does
not flicker. A machine that is only busy, with nothing at a limit, is left alone. Windows has no load average or pressure
reading, so only the disk is watched there.

## Priority

A heavy command is one that uses half a core or more. Only the commands a chat ran are touched: never the engines, their
hooks and MCP servers, MendCode itself, a terminal you opened or your other programs. Commands Codex, pi or an ACP agent run are not covered.

The system lets only an administrator raise a priority again, so a command keeps the lower one until it ends. On a free machine
that costs it nothing.

The performance runs of the [pull request reviewer](pr-review-setup.md) always start with the lower priority.

## Switch

`load_watch` is on in every [tier](tiers.md). `/tier load_watch off` turns it off: nothing is read and nothing is said.

## Cost

- Nothing while no chat works. The module loads with the first turn.
- While one works: a few system calls every 10 seconds. The process table is read only while the processor is short or the
  computer is hot.
- Tokens: about 60 for the line, only on an overloaded machine. The system prompt is no longer than before.
- Nothing is stored.
