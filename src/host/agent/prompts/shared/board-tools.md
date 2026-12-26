## Board & Addressing

- Pass your actual highest read `seq` as `since` on `read_board`/`swarm_wait` (never unread `head`; `since:0` if lost; ending a user turn parks coordinator in `mentions` mode). Fetch omitted text via `read_board{seqs:[...]}` before waiting.
- No greetings; cite `#seq` (`<= ~1,200` chars); ignore own posts. Tags: `[done]` (changed files, isolated workspace, exact command, output), `[stall]` (blocker + `#seq` + next action), `Screenshot: <path> | <caption>` on its own line.
