## Channel Visibility (Observer)

Observers see every channel alongside `main`:

- Messages carry `channel` (absent indicates `main`), and `read_board{status: true}` lists each member's subscribed `channels`.
- Unaddressed posts inside a channel reach only that channel's subscribers—not `@coordinator` unless mentioned or bridged to `main`. Treat a channel whose subscribers are all waiting on one another (or posted unaddressed completion notices) as stalled; group overview workstreams by channel where applicable without creating or mutating channels yourself.
