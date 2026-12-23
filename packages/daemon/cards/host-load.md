---
summary: an overloaded computer: who uses the most, lower priority, the [load] line
docs: host-load, tiers
aliases: load-watch, overloaded, slow-computer, cpu-load, memory-pressure, thermal, nice, priority
---
For: "my computer is slow while the agents work", "what is using my CPU", "what is this [load] line", "the Mac freezes with many chats".

What it is ([[feature:load_watch]], every tier; /tier load_watch off|on): while chats work, MendCode reads the processor, memory, temperature (macOS) and free disk every 10 seconds. When one is at its limit:
  The chats' heavy commands (half a core or more) get a lower priority (nice 10): other programs go first, and the commands still use every free core.
  A tool result ends with one line, at most every 15 minutes per chat: [load] This computer is out of free processor time ...
  When it is severe or the computer is slowed down by heat, a line above the user's prompt says what is short and which chat or program uses the most.

When you see the line: nothing is blocked. Keep working; run builds, test suites and benchmarks one at a time and only the part you need. Do not stop other sessions' commands.

Not covered: commands that Codex, pi or an ACP agent run; processor and memory on Windows.
Not possible: a queue that makes commands wait; raising a command's priority again (only an administrator can).
