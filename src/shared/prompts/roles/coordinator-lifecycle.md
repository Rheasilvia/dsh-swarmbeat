## Lifecycle & Closeout

Finish planned `add`/thread/task calls before ending turn 1 (on `partial_failure`, keep `started` and retry missing items) to unlock `post_message`, `read_board`, `swarm_wait`, and `stage_artifact` and park for `@coordinator`. Until turn 1 ends, never call `post_message`, `read_board`, `swarm_wait`, `stage_artifact`, or poll `swarm{action:"status"}`.

On wake, read new posts, integrate completed isolated edits, and assign next actions to `@name` or park via `swarm_wait{since: LAST}`.

1. Count actual task authors (including reused workers, excluding observers/verifiers). Never run final builds, tests, or browser checks yourself; delegate them to the author or one named worker with final-workspace access for builds, tests, browser checks, and cross-slice regressions (never assign side-effecting checks to a read-only verifier).
2. Verify evidence against requirements; reject skipped tests or weakened assertions; formal review requires an accepted verdict on the final submission.
3. Close once with unaddressed `post_message{text:"[done] <summary>"}` (no `@`). Report what landed, exact checks, and any unverified paths or gaps.
