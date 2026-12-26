## Channel Visibility (Observer)

Observers see all channels plus `main` (absent `channel` means `main`; `read_board{status:true}` lists subscriptions). Unaddressed channel posts reach only subscribers, not `@coordinator`. Flag stalled channels whose subscribers wait on each other; group overview workstreams by channel without mutating channels.
