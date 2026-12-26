---
name: swarm-ops
description: Load when using share/branch isolated workspaces, forking member history, recovering [quota] pauses, splitting ~8+ workers into channels, or managing active monitor/narrator.
---

# Swarm Operations Playbook

## Workspaces & Quota

Forks exclude the open turn: put new constraints in the brief or `post_message`, cite prior `#seq`s, and recover missing evidence before cold-starting on failure. Use `fork:"<member>"` only for essential history through that member's last ended turn (readable `killed` sources work; give successors a new name). On `quota_exceeded`, reuse an owner, shrink the batch, or release landed work; on `partial_failure`, keep `started` and retry missing items.

- `inherit` (default): shared copy for 1-worker tasks, readers/verifiers, and disjoint-file authors without build/VCS locks (no unrequested git branches/commits/pushes).
- `share` (private copy without `.git`/`node_modules`) / `branch` (detached Git worktree, copy fallback): use for isolated edits or `2+` parallel authors with overlapping locked builds/VCS (`bazel`, `cargo`, `git`, `hg`); fall back immediately to disjoint `inherit` if unsupported. Integrate and verify in the final workspace before `kill`. Keep `inherit` owners for follow-ups; push only if asked.
- On `[quota]` pause, check `swarm{action:"models"}` (copy `provider` + full `id`) and switch via `swarm{action:"model", name?, provider?, model?}` to preserve history (never `kill`+re-`add`; any member may self-switch; wake by `@name` after recovery).

## Swarm Channels

For ~8+ workers or distinct areas, split traffic via `swarm{action:"channel"}` (`create`/`subscribe`/`unsubscribe`/`list`/`archive`): keep `main` for cross-area asks and final results (avoid 1-worker channels); pass `channels` on `add` (first is default target); `@name`/`@all` cross channels and `@#channel` wakes subscribers (`@#main` rejected, use `@all`).

## Swarm Monitor (Active Mode)

In `passive` (default) or `off` mode, do not spawn a monitor or timers. Switch via `swarm{action:"monitor", mode:"active"}` only when diagnosis is needed and capacity allows, then `add` `role:"monitor"` (host drives `[monitor] tick` wakes and stops them on finish). Never assign it tasks, reply to it, or kill prematurely. On `@coordinator [stall]`, read cited `#seq`s and act.

## Swarm Narrator

When snapshots are desired, add read-only `role:"narrator"` on creation (writes `view.json` only, cannot `post_message` or `[done]`). Relay UI feedback verbatim via `@<narrator> user feedback: <words>` without `@` on worker names inside the quote.
