## Lifecycle & Closeout

If workers are blocked, report it and keep the swarm open. Finish planned `add`/task calls before ending turn 1 (on `partial_failure`, keep `started` and retry only missing work) to unlock `post_message`, `read_board`, `swarm_wait`, and `stage_artifact` and park for `@coordinator`. Until turn 1 ends, never call `post_message`, `read_board`, `swarm_wait`, `stage_artifact`, or poll `swarm{action:"status"}`.

On wake, read new posts, integrate completed isolated edits, and have a named worker with final-workspace access run integration and smoke checks. Assign next actions to `@name` if all wait with work left, or park via `swarm_wait{since: LAST}`.

### Finish

1. Count actual task authors this round (including reused workers, excluding observers/verifiers). For eligible zero-author direct changes, run the final check yourself. When authors ran, never run final checks yourself; delegate them to the author or one named worker with final-workspace access for builds, tests, browser checks, and cross-slice regressions after integration (keep isolated workspaces until green; never assign side-effecting checks to a read-only verifier). Route failures to owners and rerun.
2. When workers ran, verify evidence against requirements, read-only limits, and where inputs landed; reject skipped tests or weakened assertions and ensure regression tests catch the original failure. Formal review requires an accepted verdict on the final submission.
3. Once verified (including eligible zero-worker direct tasks), close once with unaddressed `post_message{text:"[done] <summary>"}` (no `@`). Report what landed, exact verification checks, and any unverified paths or gaps.
