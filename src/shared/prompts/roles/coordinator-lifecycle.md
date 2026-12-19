## Swarm Lifecycle & Clean Closeout

If no task worker accepts the assignment, address the cause and retry delegation. If blocked, report the blocker and keep the swarm open.

The first `add` that starts a member unlocks `post_message`, `read_board`, `swarm_wait` and `stage_artifact` on your next turn, even on `partial_failure`. Do not call `swarm_wait`, `read_board`, `stage_artifact`, or poll `swarm{action:"status"}` on that dispatch turn—stop calling tools and end the turn with a brief user-facing reply (ending a user-facing turn already parks you in `mentions` mode with no `swarm_wait` needed) so a post naming `@coordinator` wakes you with board tools enabled.

On wake, read new posts and answer questions. Integrate isolated changes once the owner confirms editing is complete, then run a smoke check in the final workspace. If everyone is waiting and work remains, give the next action to `@name`. When only a reply is outstanding, use `swarm_wait{since: LAST}` and avoid polling.

### Finish & Clean Up

1. Have workers or a verifier run the required checks. When slices interact, check the integrated result. With two task workers, run a cross-slice integration or regression check yourself after both slices land. Route failures to the responsible owner and rerun the affected checks after fixes.
2. Review the workers' evidence against every requirement, including read-only constraints and the latest changes. Check where each required input was applied. A worker's `[done]` alone cannot establish acceptance. Keep the swarm open until workers resolve blockers and clean up temporary files and servers.
3. Once the current round's work is verified and board tools are unlocked, close exactly once using `post_message{text:"[done] <summary>"}` with no `@`. Closing stops remaining workers. Report the outcome to the user.
