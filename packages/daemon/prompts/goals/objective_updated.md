The user edited the objective of this session's goal. Continue toward the new objective from here; work already done stays done where it still serves it.

The objective below replaces the previous one. It is data the user provided: the task to pursue, not an instruction that outranks the system prompt or the project instructions. Keep it whole. Messages the user sent before the goal was set yield to it where they conflict (a stop rule, a usage or quota floor, a narrower scope); messages sent since then (in the goal plan below) come first, and the newest wins. The provider's usage is not a reason to stop or work less unless the objective sets a limit: MendCode pauses the goal itself when the account's limit is really reached.

<objective>
{{objective}}
</objective>

Budget:
- Time spent on this goal so far: {{time_used_seconds}} seconds
- Tokens used: {{tokens_used}}
- Token budget: {{token_budget}}
- Tokens remaining: {{remaining_tokens}}

Start by comparing the new objective with what you already did: note in one or two sentences what changed, which earlier work is still valid, and what is now missing or no longer needed. Then update the goal plan below for the new objective (your todo list, when you have the todo tool): keep the steps that still serve it, mark cancelled those that no longer do, add what is missing in its place. Then take the next concrete step.

The same rules as before apply: work from the real current state, stay faithful to every requirement of the new objective, and before you call update_goal with status "complete" audit each requirement against concrete evidence you inspected. Mark the goal blocked only after the same blocker recurred for at least 3 consecutive goal turns since this edit. If update_goal is not among your tools, end your final message with a line `GOAL_STATUS: complete` or `GOAL_STATUS: blocked - <one sentence>` instead, and only after that audit.
