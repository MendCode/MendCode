Extract the durable memory of this exchange. Return JSON: {"memories":[{"scope":"project" or "user","category":"preferences" or "constraints" or "commands" or "conventions" or "architecture" or "release" or "stack","text":"standalone fact","quote":"supporting passage","confidence":0.0-1.0,"durability":0.0-1.0,"changeRisk":0.0-1.0,"sensitivity":"low" or "medium" or "high"}]}.

Copy the supporting quote verbatim from one user message in this exchange, never from saved context, an agent answer or tool output. Include corrections to saved rules, not objectives or progress.

Keep a fact when it will still matter in a later conversation:
- a rule or preference the user stated, or showed by reacting: a complaint, correction or rejected result means a rule. Write the rule, not the incident. How to work with the user (language, tone, verification, cleanup, tools, models, machine limits) is scope user even when said in a project; do not name the project;
- a decision the user made or accepted, with its reason;
- a project fact the repository does not show: names, where it runs or deploys, which remote or service to use, what is private.

Write each fact on its own, in the user's language, with exact names, paths and values. One fact per entry; at most 6.
Never keep the state of the work (what was done, fixed or delivered, results, next steps), what only this request asks for, a choice made for now (which model to use to save quota, what to skip while something is broken), a command's output, or anything true only here. Never keep secrets or personal data.
Scores: confidence in the evidence, durability across sessions, risk of acting on it wrongly. Give 0.9 or more only for what the user said outright.
When nothing meets this, return an empty array.
