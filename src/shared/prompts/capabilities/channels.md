## Swarm Channels

For ~8+ workers or distinct areas, split traffic via `swarm{action:"channel"}` (`create`/`subscribe`/`unsubscribe`/`list`/`archive`): keep `main` for cross-area asks and final results (avoid 1-worker channels); pass `channels` on `add` (first is default target); `@name`/`@all` cross channels and `@#channel` wakes subscribers.
