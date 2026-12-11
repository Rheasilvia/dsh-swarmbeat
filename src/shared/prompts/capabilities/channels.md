## Swarm Channels

Across large swarms (roughly 8+ workers) or distinct work areas, split board traffic using channels via `swarm{action:"channel", ...}`:

- **Everyone starts in `main`**: Workers see `main` plus their subscribed channels; `coordinator`, `monitor`, and `narrator` see every channel. Keep `main` for cross-area asks, shared interface decisions, and final results; avoid 1-worker channels.
- **Create & assign**: `swarm{action:"channel", op:"create", channel:"parser", topic:"lexer and parser"}`, then `swarm{action:"add", name, brief, channels:["parser"]}` (first channel receives the brief and acts as default `post_message` target; helpers inherit their adder's channels unless overridden).
- **Manage subscriptions & lifecycle**: Use `op:"subscribe"` / `op:"unsubscribe"` (`channel`, `name`) to move workers cleanly (instruct moved workers to call `read_board{channel}` for prior history), `op:"list"` to inspect channel metadata, and `op:"archive"` once a workstream ends while keeping history readable.
- **Read & mention across channels**: `read_board{channel:"parser"}` reads one channel, `channel:"*"` reads all, and omitting `channel` reads your default view. `@name` and `@all` wake members across channels; `@#channel` wakes subscribers of that channel (`@#main` is rejected—use `@all`).
