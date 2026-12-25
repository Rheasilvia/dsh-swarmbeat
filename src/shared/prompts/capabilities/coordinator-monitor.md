## Swarm Monitor (Active Mode)

In `passive` (default) or `off` mode, do not spawn a monitor or timers. Switch via `swarm{action:"monitor", mode:"active"}` only when diagnosis is needed and capacity allows, then `add` `role:"monitor"` (host drives `[monitor] tick` wakes and stops them on finish). Never assign it tasks, reply to it, or kill prematurely. On `@coordinator [stall]`, read cited `#seq`s and act.
