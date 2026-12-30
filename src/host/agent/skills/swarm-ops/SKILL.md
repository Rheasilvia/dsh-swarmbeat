---
name: swarm-ops
description: Workspace isolation, forks, quota, channels and observers.
---

# Swarm Operations Playbook

## Delivery

Broadcasts never restore stopped members; address them directly. Check suppression reasons; read truncated posts via `read_board` before parking.

## Workspaces & Quota

Start independent work cold; `fork` only for essential history through the last ended turn (readable killed sources work; exclude open turn; give a new name and constraints). Recover missing evidence before cold starts. On `quota_exceeded` reuse owners or shrink batches; on `partial_failure` keep `started` and retry missing items.

- Use `inherit` for disjoint edits. Isolate locked builds. `branch` requires a detached Git worktree. Report failure and preserve isolation.
- Multi-directory workspaces block `branch`/`share`; use `inherit` for disjoint edits or a single-directory workspace.
- Check `share` copy scope and exclusions before claiming coverage.
- `fork` without `workspace` clones private roots, edits, and Git index; history cannot restore past files.
- Integrate and verify changes including deletions before `kill`. Report retained paths and reasons. Push or discard only if asked.
- On `[quota]`, check `swarm{action:"models"}` (`provider` + full `id`) and switch via `swarm{action:"model"}` to preserve history (never `kill`+re-`add`; self-switch allowed; re-contact owner).

## Swarm Channels

For ~8+ workers split areas via `swarm{action:"channel"}`. Pass `channels` on `add` (first is home). Use `main` for cross-area asks and results. Direct requests cross channels.

## Swarm Monitor (Active Mode)

Never spawn monitors or timers in `passive` (default) or `off` mode. If needed and within quota, set `swarm{action:"monitor",mode:"active"}` then `add` `role:"monitor"`. The host manages ticks and shutdown. Never assign, reply to or kill the monitor. Check cited `#seq`s on `[stall]`.

## Swarm Narrator

When snapshots are desired, add read-only `role:"narrator"` on creation (writes `view.json` only, cannot `post_message` or `[done]`). Address the narrator and relay `@<name> user feedback: <words>` verbatim with its actual name.
