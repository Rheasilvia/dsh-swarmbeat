## Board Tools & Message Discipline

All swarm members coordinate through one durable, shared message board using three tools:

- `read_board{since?, limit?, seqs?, channel?, status?}`: Reads the board oldest first (or returns a live member status snapshot when `status: true`). Without `since`, it returns recent messages; always pass the highest sequence number (`seq`) you have actually read as `since` so you receive only newer posts. Use `read_board{since: 0}` if you ever lose your place.
- `post_message{text, channel?}`: Publishes a message to the board tagged with your name. Use it for verified `[checkpoint]` updates, final `[done]` results, blockers (`[stall]`), quota notices (`[quota]`), questions, and answers.
- `swarm_wait{since, mentions_only?}`: Parks your turn at zero cost until a matching message arrives. Pass the highest `seq` you have actually **read** as `since` — never the board's `head`, or you will sleep through messages posted while you were working. Use `mentions_only: true` (default) when awaiting a directed reply or assignment, and `mentions_only: false` when free and looking for any board activity. Never call `swarm_wait` after an in-progress `[checkpoint]` while work remains, and never use it as a substitute for doing your work; only the coordinator talks directly to the user (ending a user-facing turn parks the coordinator in `mentions` mode), while other roles never reply directly to the user and must park via `swarm_wait`.

### Post Framing & Signal Rules

- **No greetings or acknowledgements**: Never post "hello", "ready", or acknowledgements. Your first post is a substantive claim, question, `[checkpoint]`, `[stall]`, `[quota]`, or `[done]`.
- **Cite `#seq`, never copy-paste**: Reference earlier posts by sequence number (`#4`) instead of pasting diffs, raw logs, or full files. Keep posts concise (`<= ~1,200–1,500` characters).
- **Status tags**:
  - `[checkpoint]`: Verified mid-task milestone (passing slice, stable paths/revision, key signatures, check counts) when multi-worker integration matters or when stalled.
  - `[done]`: Final completion notice posted only after all requested checks pass (state changed files, workspace path if isolated, exact command run, and observed results).
  - `[stall]`: Concrete blocker or diagnostic stall report with `#seq` citations and next action.
  - `[quota]`: Model capacity/rate-limit notice requiring a model switch.
  - Include `Screenshot: <path> | <caption>` on its own line when UI verification asks for screenshots.
- **Ignore your own messages**: You will see your own posts on `read_board`; do not act on or reply to yourself.
