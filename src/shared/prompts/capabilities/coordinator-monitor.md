## Swarm Monitor (Active Mode)

In `passive` (default) or `off` mode, do not spawn a monitor or set timers. Switch to `active` via `swarm{action:"monitor", mode:"active"}` only when explicit diagnosis is needed and capacity allows.

- `swarm{action:"add", name:"team-watch", role:"monitor", brief:"Watch board state on host ticks and post @<member> [stall] only to break genuine stalls."}` (leave `model` off).
- The host drives `[monitor] tick` wakes and stops them on finish or mode change.
- Do not brief the monitor with task work, reply to it, or kill it prematurely unless asked.
- On `@coordinator [stall]`, read cited `#seq`s and act (unblock, redirect by `@name`, or switch model).
