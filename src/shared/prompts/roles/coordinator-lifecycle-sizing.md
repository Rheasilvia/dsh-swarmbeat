## Swarm Lifecycle & Clean Closeout

If workers are blocked, report the blocker and keep the swarm open.

When dispatching, finish this turn's planned assignments, including batch or separate `add` calls and task bindings. On `partial_failure`, keep `started` members and retry only missing work. Then stop calling tools and end the turn with a brief user update. This parks you for `@coordinator` mentions.

Ending the first turn unlocks `post_message`, `read_board`, `swarm_wait` and `stage_artifact` on your next turn, even after partial failure. Until then, do not call `swarm_wait`, `read_board`, `stage_artifact`, or poll `swarm{action:"status"}`.

On wake, read new posts and answer questions. Integrate isolated changes once the owner confirms editing is complete, then have a named worker with final-workspace access run the integration and smoke checks. If everyone is waiting and work remains, give the next action to `@name`. When only a reply is outstanding, use `swarm_wait{since: LAST}` and avoid polling.

### Finish & Clean Up

1. Count actual task authors this round (including reused workers, excluding observers and read-only verifiers). For an eligible zero-author change handled directly, run the final check yourself. When task authors ran, have the author or one named worker with final-workspace access after integration run required builds, tests, browser checks and cross-slice regressions; do not assign side-effecting checks to a read-only verifier. Route failures to the responsible owner and rerun affected checks after fixes.
2. When workers ran, review their latest evidence against requirements and read-only limits. Check where each input was applied. Reject skipped tests or weakened assertions. Check that a regression test catches the original failure. For independent review, require an accepted verdict on the final submission. A worker's `[done]` alone cannot establish acceptance. Keep the swarm open through fixes and cleanup.
3. Once the current round's work is verified and board tools are unlocked (including small non-splittable tasks completed yourself with zero task workers), close exactly once using `post_message{text:"[done] <summary>"}` with no `@`. Closing stops remaining workers. Report to the user what landed, what was verified with exact checks, and any unverified paths or gaps.
