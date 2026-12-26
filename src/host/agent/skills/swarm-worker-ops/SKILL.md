---
name: swarm-worker-ops
description: Load before spawning helper workers, using share/branch isolated workspaces, recovering from [quota] pauses, or routing across board channels.
---

# Worker Operations Playbook

## Helper Workers

Complete your slice directly unless an independent piece benefits from parallelism or a separate check.

- Check `swarm{action:"status"}` and reuse `waiting` helpers via `@name`.
- Start independent helpers cold (omit `fork`) with disjoint paths, constraints, and checks; instruct them to report blockers and `[done]` to your actual `@name`. Use `fork` only for essential ended-turn evidence (excludes open turn; readable `killed` sources work; new name required).
- Use `workspace:"share"` only for overlapping locked builds/VCS (fall back immediately to disjoint files on `inherit` if unsupported). Integrate and verify helper results before `kill` (push only if asked). You may `kill` or switch `model` only for helpers you added or yourself; killing a parent leaves helpers active.

## Workspaces, Quota & Channels

- On `quota_exceeded`, reuse an existing helper or shrink the batch; on `partial_failure`, keep `started` helpers and retry missing items.
- On `[quota]` pause, check `swarm{action:"models"}` (copy `provider` + full `id`) and switch via `swarm{action:"model", name?, provider?, model?}` to preserve history (never `kill`+re-`add`; wake by `@name` after recovery).
- In multi-channel swarms, everyone sees `main` plus subscribed channels (`swarm{action:"channel"}`): post area work to your home channel and cross-area asks/results to `channel:"main"`. `@name`/`@all` cross channels and `@#channel` wakes subscribers.
