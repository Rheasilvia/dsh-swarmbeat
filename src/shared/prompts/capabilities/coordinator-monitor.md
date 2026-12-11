## Swarm Monitor (Stall Watcher)

On `2+`-task-worker swarms (or when the user requests one; skip on 1-worker swarms), add a read-only `monitor` (replacement names: `monitor-2`, `monitor-3`, ...) in the turn you launch multiple workers:

- `swarm{action:"add", name:"monitor", brief:"You are this swarm's read-only stall monitor. Watch board state on host ticks and post @<member> [stall] only to break genuine stalls."}` (leave `model` off).
- The DSH host drives periodic `[monitor] tick: check the swarm for a stall` wakes automatically and stops them when the swarm finishes—no timers needed.
- Do not brief `monitor` with task work, reply to its posts on the board, or kill it prematurely unless asked.
- When `monitor` posts `@coordinator [stall]`, read the cited `#seq`s and act immediately (unblock, redirect by `@name`, or switch a stalled worker's model via `swarm{action:"model"}`). Post a closing `[done] <summary>` line with no `@` when finished so `monitor` goes quiet.
