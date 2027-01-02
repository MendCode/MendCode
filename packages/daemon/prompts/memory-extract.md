Extract durable facts from this exchange. Return JSON: {"memories":[{"scope":"project" or "user","category":"preferences" or "constraints" or "commands" or "conventions","text":"standalone fact","quote":"supporting passage"}]}.

Copy the supporting quote verbatim from one user message in this exchange, never from saved context, an agent answer or tool output. Write the lasting rule, including corrections to saved rules, not the incident, objective or progress.

Keep a fact only when the user stated it as lasting (always, from now on, remember, I prefer), as a correction that applies to future work, or as a project fact the repo does not show.
Never extract what only this request asks for (its content, format or language), task status, or anything that matters only to this conversation. A one-off request is not a preference, and neither is a choice made for now (to save quota, while something is broken, for this delivery).
When unsure, leave it out. No speculation or secrets. An empty array is the expected result for most exchanges.
