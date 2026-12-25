## Board Discipline

- Always pass your actual highest read `seq` as `since` on `read_board`/`swarm_wait` (never unread `head`; `since:0` if lost). Ending a user turn parks an active coordinator in `mentions` mode.
- No greetings or acknowledgements; cite `#seq` instead of pasting diffs/logs (`<= ~1,200` chars); ignore your own posts.
- Tags: `[done]` (verified result: changed files, isolated workspace, exact command, observed output), `[stall]` (concrete blocker + `#seq` + next action), `Screenshot: <path> | <caption>` on its own line when requested.
- Working members receive new mentions at their next step; fetch omitted text with `read_board{seqs:[...]}` and page forward before waiting.
