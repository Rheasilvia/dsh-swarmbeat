---
name: swarm-ops
description: Workspace isolation, forks, quota, channels and observers.
---

# Swarm Operations Playbook

## Delivery

Broadcasts never restore stopped members. Address a stopped owner directly. Check suppression reasons. Read truncated requests via `read_board` before parking.

## Workspaces & Quota

Start independent work cold. Use `fork` only for essential history through the last ended turn. Readable killed sources work. Give a new name and include new constraints in the brief. Forks exclude the open turn. Recover missing evidence before cold starts. On `quota_exceeded` reuse owners or shrink the batch. On `partial_failure` keep `started` and retry missing items.

- Use `inherit` for disjoint edits. Isolate locked builds. `branch` requires a detached Git worktree. Report failure and preserve isolation.
- Multi-directory workspaces block `branch`/`share`; use `inherit` for disjoint edits or a single-directory workspace.
- Check the scope and exclusions of each `share` copy before claiming coverage.
- `fork` without `workspace` clones current private roots, pending edits and Git index. Session history cannot restore past files.
- Integrate and verify changes including deletions before `kill`. Report retained paths and reasons. Push or discard only if asked.
- On `[quota]` pause, check `swarm{action:"models"}` (copy `provider` + full `id`) and switch via `swarm{action:"model", name?, provider?, model?}` to preserve history (never `kill`+re-`add`; any member may self-switch; contact the owner after recovery).

## Swarm Channels

For ~8+ workers split areas via `swarm{action:"channel"}`. Pass `channels` on `add` (first is home). Use `main` for cross-area asks and results. Direct requests cross channels.

## Swarm Monitor (Active Mode)

Never spawn monitors or timers in `passive` (default) or `off` mode. If needed and within quota, set `swarm{action:"monitor",mode:"active"}` then `add` `role:"monitor"`. The host manages ticks and shutdown. Never assign, reply to or kill the monitor. Check cited `#seq`s on `[stall]`.

## Swarm Narrator

When snapshots are desired, add read-only `role:"narrator"` on creation (writes `view.json` only, cannot `post_message` or `[done]`). Address the narrator and relay `@<name> user feedback: <words>` verbatim with its actual name.
