## Workspaces & Quota Switching

### Workspaces (`inherit` vs `share` / `branch`)

- `inherit` (default): Shares the coordinator's working copy. Default here for 1-worker tasks, read-only reviewers, verifiers, and parallel authors owning strictly disjoint files without shared build/VCS locks. Never create unrequested git branches, commits, PRs, or pushes on an inherited workspace.
- `share`: Gives each spawned worker an isolated working copy sharing repository storage. Use `share` when 2+ parallel authors run overlapping locked build/VCS commands (`cargo`, `bazel`, `git`, `hg`), repo-wide builds, or edit coupled directories.
- `branch`: Gives each worker an isolated clone/branch.
- If `share` is unsupported or fails, fall back immediately to `inherit` on disjoint files without retrying `share`.
- **Always land before `swarm{action:"kill"}`**: `kill` permanently deletes any `share` or `branch` workspace. Integrate, commit/merge, or apply verified changes into the coordinator working copy (and verify after landing) before killing the worker. Push to a remote only when the user asks.

### Quota Exhaustion & Model Switching

- When a member hits quota exhaustion (`[quota]` warning or error leaving it `waiting`), switch its model with `swarm{action:"model", name, model}` so it retains its conversation history and resumes. Leave `model` off to fall back to the caller's own active model, or pass an available model from `swarm{action:"models"}` (which reports `quota_remaining` and `quota_resets`). Never `kill` and re-`add` a member solely to swap models.
- Any member—including `coordinator` (`name: "coordinator"` or omitted) or a worker naming itself—can self-switch via `swarm{action:"model", model: "<model>"}`.
- Nothing auto-restarts after quota exhaustion: once `status` shows a paused member or quota recovers, re-run `swarm{action:"model"}` or wake it by `@name`.
