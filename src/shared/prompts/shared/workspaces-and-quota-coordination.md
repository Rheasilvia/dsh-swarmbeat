## Workspaces & Quota

Forks exclude the open turn: put new constraints in the brief or `post_message`, cite prior `#seq`s, and recover missing evidence before cold-starting on failure. On `quota_exceeded`, reuse an owner, shrink the batch, or release landed work; on `partial_failure`, keep `started` and retry missing items.

- `inherit` (default): readers, verifiers, and disjoint-file authors (no unrequested git branches/commits/pushes).
- `share`/`branch`: use `share` for `2+` parallel authors with overlapping locked builds/VCS (`bazel`, `cargo`, `git`, `hg`) or coupled edits; fall back immediately to disjoint `inherit` if unsupported. Integrate and verify before `kill`; keep `inherit` owners for follow-ups.
- On `[quota]` pause, check `swarm{action:"models"}` (copy `provider` + full `id`) and switch via `swarm{action:"model", name?, model?}` to preserve history (never `kill`+re-`add`; any member may self-switch; wake by `@name` after recovery).
