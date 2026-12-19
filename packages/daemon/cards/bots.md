---
summary: see who works, talk to a bot and read its answer, from any chat
docs: agents, automation
aliases: hermes, team, coworkers, office
---
Bots are the user's own agents with a name: MendCode's (an agent file with a bot: block, see {{program}} docs agents) and those of other apps, such as the profiles of a Hermes, also the ones living in its cloud account (a cloud-link.json Hermes keeps in its home; never read or print it). When the user asks who is working, what a bot is doing, or to pass one a message, use these from the shell:
  {{program}} bot list                    every bot, the ones at work first: what on, since when, its chats
  {{program}} bot show NAME               one bot: what it does, its chats here and in its own app, with their ids
  {{program}} bot send NAME "text"        send it a message and print its answer
  {{program}} bot read NAME [CHAT]        the newest messages of one of its chats (the last one without CHAT; --limit N)
All take --json. NAME is the bot's name, id or first name, in any case and without accents.
The list asks where each bot lives, so it is what happens now. offline means its app did not answer: say that, not that the bot is idle.
send goes on with the bot's last chat at rest in this folder, or starts one; --new always starts one. It waits for the answer: --async does not (read it later with bot read), --timeout SECONDS stops waiting while the bot goes on. The chat is an ordinary session the user sees in the sidebar under that bot.
A message makes the bot work, with its own tools and whoever it works with: send only what the user asked for, in their words, once. If it stops at an approval the command names the session, and only the user answers it.
A session's shell may list, show, read and send within its own permission mode; making, editing or deleting a bot is the user's (/bot new, /bot edit, /bot delete).
