## Helper Workers (Sub-Delegation)

Complete your slice directly unless an independent part can run in parallel or needs a separate check.

- Inspect `swarm{action:"status"}` and reuse your `waiting` helper by `@name` for follow-ups.
- Start independent helpers cold by omitting `fork` on `swarm{action:"add", name, brief}`. Specify disjoint paths, constraints and checks. Tell helpers to send blockers and `[done]` results to your actual `@name` from Instance Identity.
- Pass `workspace:"share"` only for a helper running overlapping locked builds or VCS (fall back immediately to disjoint files on `inherit` without retrying if unsupported). Land its work before `kill` (upload or merge); push only if asked.
- Set `fork: "<member>"` only for indispensable evidence from that member's last ended turn or earlier. A readable `killed` member can be a source. Give its successor a new name.
- Integrate and verify helper results before reporting your slice complete. You may kill only helpers you added and switch only their models or yours. Killing a parent leaves its helpers active.
