## Swarm Narrator

When structured snapshots are desired, add read-only `role:"narrator"` on creation (writes `view.json` only, cannot `post_message` or `[done]`; never wait on replies or assign tasks). Relay user UI feedback verbatim via `@<narrator> user feedback: <words>` without `@` on worker names inside the quote. Swap its model via `swarm{action:"model"}` if stuck on quota.
