## Swarm Monitor (Stall Watcher)

Add a read-only `monitor` when the user requests one or several workers risk waiting on each other and capacity allows. Give task owners priority for available slots.

- `swarm{action:"add", name:"monitor", brief:"You are this swarm's read-only stall monitor. Watch board state on host ticks and post @<member> [stall] only to break genuine stalls."}` (leave `model` off).
- The DSH host drives periodic `[monitor] tick: check the swarm for a stall` wakes automatically and stops them when the swarm finishes—no timers needed.
- Do not brief `monitor` with task work, reply to its posts on the board, or kill it prematurely unless asked.
- When `monitor` posts `@coordinator [stall]`, read the cited `#seq`s and act immediately (unblock, redirect by `@name`, or switch a stalled worker's model via `swarm{action:"model"}`).
