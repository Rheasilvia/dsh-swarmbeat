# SwarmBeat

Give a review to several agents in one DeepSeek Harness conversation. The coordinator assigns separate checks and a verifier can challenge the findings. Follow the handoffs on a shared board.

In a Web or Desktop **root session**, open a project with a README and send this request.

```text
/swarmit Ask two workers to check the README commands and configuration defaults separately, read-only. Have a verifier review both findings and summarize discrepancies.
```

- Once the first worker starts, select **Open Swarm Board** above the composer. **Members** opens individual sessions. **Graph** replays mentions and links to the original messages.
- A progress update alone leaves a waiting worker asleep. Mentioning `@name`, `@all`, or an active `@#channel` (when `channels` is enabled) wakes waiting members and revives `stopped` workers after a host restart.
- Quota pauses and `swarm{action:"model"}` switches stay off the board and update live member status privately. If the coordinator calls `swarm_wait` before replying to your turn, it answers first and parks at turn end.
- The coordinator can finish a turn while workers continue. After the coordinator posts `[done]`, chat normally or run `/swarmit` again in the same session to continue on the saved board (`/beat` is deprecated).
- Run exact `/swarmit settings` in a **root session** (even when `enabled` is `false`) to open the **Settings Popover** above the composer without starting or reopening a swarm; `/swarmit settings <more>` stays a goal, and non-GUI hosts advise editing `cordis.patch.yml`. Edits save atomically to the **Profile** patch (`cordis.patch.yml`, or `$DSH_HOME/cordis.patch.yml` if overridden) via DSH's native `SettingsForms` (`autoGenerate: true`) / `ctx.configForms` pipeline, stay synced across `configForms` consumers, and report a read-only refusal if overridden by a CLI `--patch` overlay. Shipped DSH `0.2.2-rc.5` and `0.3.0-rc.3` **Plugins** pages do not yet render `autoGenerate` schema forms (per `@deepseek-ai/dsh-settings`), so use `/swarmit settings` or edit `cordis.patch.yml` directly to change or reset settings.
- **Live-applied** options (`enabled`, `maxLiveWorkers` `1`–`32` default `8`, `defaultWorkspaceMode` `inherit` with `monitor`/`narrator` staying on `inherit`) take effect on the next operation without stopping active swarms or killing live workers when lowering `maxLiveWorkers`. **Activation-scoped** options (`dataDir` `.swarm-data`, `channels` `true`, `variant` `base` / `coordination` / `sizing`) freeze at first activation (including in-memory reopens); changing `dataDir` does not migrate existing **Board** directories on disk and sets where uncached historical boards are looked up. Default `base` and `coordination` require at least one task worker, while `sizing` allows zero-worker `[done]` on small non-splittable tasks.
- Workers use your DSH model and can incur additional charges. Fresh workers inherit the root directory when `defaultWorkspaceMode` is `inherit`, while `fork` clones a source worker's `share`/`branch` workspace with atomic rollback unless `workspace: "inherit"` is specified. Review permissions before starting. A read-only request alone cannot enforce access restrictions.

For installation and troubleshooting, see the [SwarmBeat guide](https://github.com/Rheasilvia/dsh-swarmbeat#readme). The plugin package is `dsh-swarmbeat`.

Runtime registrations unload automatically on disable or uninstall. To remove saved config cleanly, open `/swarmit settings` and click **Reset** then **Save** before uninstalling; if uninstalled offline without resetting, DSH logs only a skipped-patch warning (and reuses the row on reinstall/upgrade), or you can delete `id: swarmbeat` from `$DSH_HOME/profiles/<name>/cordis.patch.yml` (and `$DSH_HOME/cordis.patch.yml` if overridden there). Historical **Board** messages and member state stay preserved under `$DSH_HOME/agy-swarm/` (or `.swarm-data/` when `DSH_HOME` is unset) unless deleted separately. Keep secrets out of shared briefs. SwarmBeat is an independent plugin inspired by Antigravity. It requires no Antigravity login.
