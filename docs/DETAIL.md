# SwarmBeat

Give a review to several agents in one DeepSeek Harness conversation. The coordinator assigns separate checks and a verifier can challenge the findings. Follow the handoffs on a shared board.

In a Web or Desktop **root session**, open a project with a README and send this request.

```text
/swarmit Ask two workers to check the README commands and configuration defaults separately, read-only. Have a verifier review both findings and summarize discrepancies.
```

- Once the first worker starts, select **Open Swarm Board** above the composer. **Members** opens individual sessions. **Graph** replays mentions and links to the original messages.
- A progress update alone leaves a waiting worker asleep. Mentioning `@name`, `@all`, or an active `@#channel` (when `channels` is enabled) wakes waiting members and revives `stopped` workers after a host restart.
- Quota pauses and `swarm{action:"model"}` switches stay off the board and update live member status privately. If the coordinator calls `swarm_wait` before replying to your turn, it answers first and parks at turn end.
- The coordinator can finish a turn while workers continue. After the coordinator posts `[done]`, chat normally or run `/swarmit` again (or the deprecated `/beat` alias) in the same session to continue on the saved board.
- Configure `variant` (`base`, `coordination`, `sizing`; default `base`), `channels` (`true` by default; `false` strips channel tools and routing), `maxLiveWorkers` (`8`), `defaultWorkspaceMode` (`inherit`), `dataDir` (`.swarm-data`), and `enabled` (`true`). Default `base` and `coordination` require at least one task worker, while `sizing` allows zero-worker `[done]` on small non-splittable tasks.
- Workers use your DSH model and can incur additional charges. Fresh workers inherit the root directory when `defaultWorkspaceMode` is `inherit`, while `fork` clones a source worker's `share`/`branch` workspace with atomic rollback unless `workspace: "inherit"` is specified. Review permissions before starting. A read-only request alone cannot enforce access restrictions.

For installation and troubleshooting, see the [SwarmBeat guide](https://github.com/Rheasilvia/dsh-swarmbeat#readme). The plugin package is `dsh-swarmbeat`.

Board messages and member state persist after you quit or remove the plugin. Keep secrets out of shared briefs. SwarmBeat is an independent plugin inspired by Antigravity. It requires no Antigravity login.
