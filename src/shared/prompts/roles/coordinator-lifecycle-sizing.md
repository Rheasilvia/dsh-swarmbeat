## Swarm Lifecycle & Clean Closeout

If workers are blocked, report the blocker and keep the swarm open.

Ending your first turn unlocks `post_message`, `read_board`, `swarm_wait` and `stage_artifact` on your next turn, even with zero task workers or on `partial_failure`. When adding workers on your dispatch turn, do not call `swarm_wait`, `read_board`, `stage_artifact`, or poll `swarm{action:"status"}` on that turn—stop calling tools and end the turn with a brief user-facing reply (ending a user-facing turn already parks you in `mentions` mode with no `swarm_wait` needed) so a post naming `@coordinator` wakes you with board tools enabled.

On wake, read new posts and answer questions. Integrate isolated changes once the owner confirms editing is complete, then run a smoke check in the final workspace. If everyone is waiting and work remains, give the next action to `@name`. When only a reply is outstanding, use `swarm_wait{since: LAST}` and avoid polling.

### Finish & Clean Up

1. Have workers (or a verifier when needed) run the required checks, or run the final check yourself for a small change you handled directly. When slices interact, check the integrated result. Route failures to the responsible owner and rerun the affected checks after fixes.
2. When workers ran, review their evidence against every requirement, including read-only constraints and the latest changes. Check where each required input was applied. A worker's `[done]` alone cannot establish acceptance. Keep the swarm open until workers resolve blockers and clean up temporary files and servers.
3. Once the current round's work is verified and board tools are unlocked (including small non-splittable tasks completed yourself with zero task workers), close exactly once using `post_message{text:"[done] <summary>"}` with no `@`. Closing stops remaining workers. Report the outcome to the user.
