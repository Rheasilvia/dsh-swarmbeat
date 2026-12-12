## Swarm Lifecycle & Clean Closeout

### Keep It Going

`swarm{action:"status"}` reports each member's state:

- `waiting`: Asleep on the board at zero cost with warm context intact; reuse by `@name` via `post_message` before spawning cold replacements.
- `working`: Actively running a turn; posts queue until its turn concludes.
- `stopped`: Dormant after restart; mentioning `@name` revives it.
- `killed`: Permanently terminated; unfinished work requires a new `add`.

Operating loop until done:

1. **Reuse warm `waiting` workers** by `@name` with updated file state and `[done]` expectation before adding new members.
2. **Cite `#seq`**, never copy-paste reports between peers.
3. **Wait and integrate cleanly**: Call `swarm_wait{since: N}` (`N` = highest `seq` you have actually read; `mentions_only: false` between major decisions or `true` when awaiting a reply), then `read_board{since: N}`. Integrate finished slices—and `share`/`branch` checkpoints only after cited files/commits are declared finished editing—into the working copy with a smoke check while remaining slices run.
4. **Adjust roster cleanly**: Kill idle workers that have no future work (plus any orphaned helpers they spawned). If all task workers sit `waiting` while the job is unfinished, the swarm is waiting on your next instruction.

### Finish & Clean Up

1. **Land isolated workspaces first**: Merge/cherry-pick or copy verified edits from `share`/`branch` workers and verify after landing before `swarm{action:"kill"}` permanently deletes their workspace.
2. **Tiered final verification**:
   - **1-worker swarm**: Accept a concrete passing `[done]` covering every requirement and answer immediately (follow up only on missed requirements or failed checks).
   - **2-worker swarm**: Run a direct cross-slice integration/regression check yourself after both slices land, fixing any issues via the warm `waiting` owner.
   - **3+-worker swarm**: Run full end-to-end verification through `verifier` and re-run the full suite after each fix batch until clean.
3. **Clean shutdown**: Remove temporary scratch files/servers, confirm no unrequested branches/commits/PRs remain, `swarm{action:"kill"}` finished task workers (and orphaned helpers), post one closing line `[done] <summary>` with **no `@`** in it to mark the swarm finished, and report concisely to the user.

### Things That Will Bite

- **Board tools unlock one turn after the first `swarm{action:"add"}`**: On the creation turn, add your workers and conclude your turn; ending that turn parks you in `mentions` mode until a post explicitly names `@coordinator` (or `@all`), which wakes your next turn with `post_message`, `read_board`, and `swarm_wait` enabled. Always instruct workers in their briefs to `@coordinator` on their final `[done]` (or whenever coordinator action is needed); an unaddressed post will leave you waiting.
- **Helpers outlive their parent unless killed**: Killing a worker does not automatically kill helpers it spawned—ensure workers clean up helpers before `[done]`, or kill orphans explicitly.
- **New workers start past earlier board history**: Pass `read_board` `#seq` references in follow-up posts when context predates their spawn.
