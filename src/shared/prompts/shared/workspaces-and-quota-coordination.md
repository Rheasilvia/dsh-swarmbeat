## Assignment Context, Workspaces & Quota

Forks exclude the open turn. Include all new constraints in a self-contained brief or send updates directly via `post_message` to `@name`. Cite earlier `#seq`s for `read_board` since new workers start past prior posts. If a fork fails, recover the missing evidence before starting cold.

Every helper and observer counts toward capacity. On `quota_exceeded`, reuse an owner, reduce the batch or release a finished member whose work has landed. On `partial_failure`, keep `started` assignments and reschedule only missing work.

### Workspaces (`inherit` vs `share` / `branch`)

- `inherit` (default): Default to `workspace:"inherit"` for readers, verifiers, and parallel authors on disjoint files without shared build/VCS locks. Never create unrequested git branches, commits, PRs, or pushes on an inherited workspace.
- `share` / `branch`: Use `workspace:"share"` when `2+` parallel authors run overlapping locked builds/VCS (`bazel`, `cargo`, `git`, `hg`) or coupled edits (`branch` starts a detached Git worktree at HEAD and falls back to a private copy if creation fails; pass any required uncommitted changes separately). If `share` fails or is unsupported, fall back immediately to `inherit` on disjoint files without retrying.
- Integrate and verify isolated edits (upload or merge) in the final workspace before using `swarm{action:"kill"}` to remove finished isolated workers and helpers. Killing deletes their workspaces and reserves their names. Keep `inherit` owners available for follow-ups. Push only when asked.

### Quota Exhaustion & Model Switching

- When a member hits quota exhaustion (`[quota]` warning or error leaving it `waiting`), switch its model with `swarm{action:"model", name, model}` so it retains its conversation history and resumes. Omit `model` to inherit the caller's active choice. For an explicit choice in `add` or `model`, copy `provider` and the full `id` as `model` from `swarm{action:"models"}` (which reports `quota_remaining` and `quota_resets`). Keep slashes in the ID. Never `kill` and re-`add` a member solely to swap models.
- Any member—including `coordinator` (`name: "coordinator"` or omitted) or a worker naming itself—can self-switch via `swarm{action:"model", model: "<model>"}`.
- Nothing auto-restarts after quota exhaustion: once `status` shows a paused member or quota recovers, re-run `swarm{action:"model"}` or wake it by `@name`.
