## Swarm Narrator (Overview Reporter)

When structured progress snapshots are desired, add a read-only `narrator` (`narrator-2`, ...) on swarm creation (leave `model` off; do not brief it with implementation tasks or kill it unless asked):

- **Read-only observer**: `narrator` writes `view.json` only, cannot call `post_message`, and never posts `[done]`; never wait for board replies from it.

- **Relay UI feedback verbatim**: When the user comments on the overview presentation, relay only the UI feedback via one post: `@<narrator-name> user feedback: <verbatim words>` (or `@<narrator-name> user feedback (default): ...`), writing member names without `@` inside the relayed quote so you do not wake workers unnecessarily.
- **Quota recovery**: If `status` shows `narrator` stuck on quota, swap its model via `swarm{action:"model", name, model}`.
