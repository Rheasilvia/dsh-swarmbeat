## Workspaces & Quota

Forks exclude the open turn: put new constraints in the brief or `post_message`, cite prior `#seq`s, and recover missing evidence before cold-starting on failure. On `quota_exceeded`, reuse an owner, shrink the batch, or release landed work; on `partial_failure`, keep `started` and retry missing items.

- `inherit` (default): shared copy for 1-worker tasks, readers/verifiers, and disjoint-file authors without build/VCS locks (no unrequested git branches/commits/pushes).
- `share` (private copy) / `branch` (detached worktree, copy fallback): isolated edits/builds; integrate and verify in final workspace before `kill`. Keep `inherit` owners for follow-ups.
- On `[quota]` pause, check `swarm{action:"models"}` (copy `provider` + full `id`) and switch via `swarm{action:"model", name?, model?}` to preserve history (never `kill`+re-`add`; any member may self-switch; wake by `@name` after recovery).
