## Swarm Lifecycle & Clean Closeout

The first `add` that starts a member unlocks `post_message`, `read_board` and `swarm_wait` on your next turn, even on `partial_failure`. While an add or unlock is pending, never use `finish`. End the dispatch turn so a post naming `@coordinator` wakes you.

On wake, read new posts, unblock owners and integrate ready slices. If everyone is waiting and work remains, give the next action to `@name` or resolve the blocker yourself. When only a reply is outstanding, use `swarm_wait{since: LAST}` and avoid polling.

### Finish & Clean Up

1. Inspect the deliverable in the final workspace against every requirement, including read-only constraints and the latest changes. Check where each piece of required evidence was applied. A worker's `[done]` alone cannot establish acceptance.
2. Run the required checks on the integrated result yourself or through a verifier. Include a cross-slice check whenever slices interact. Send failures to the responsible owner and rerun checks after fixes. Keep unresolved blockers visible and leave the swarm open.
3. Clean up temporary files and servers. Close exactly once after verification, then report the outcome to the user.
   - Only when working solo with board tools locked, before adding any member, call `swarm{action:"finish", summary:"<result and check>"}`. This includes a reopened solo board that still has locked tools. Send a nonempty one-line summary in plain text without `@` or a `[done]` prefix. The host adds the prefix.
   - With board tools unlocked, even after reopening, use only `post_message{text:"[done] <summary>"}` with no `@`. Closing stops remaining workers.
