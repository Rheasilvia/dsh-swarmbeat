## Helper Workers

Complete your slice directly unless an independent piece benefits from parallelism or a separate check.

- Check `swarm{action:"status"}` and reuse `waiting` helpers via `@name`.
- Start independent helpers cold (omit `fork`) with disjoint paths, constraints, and checks; instruct them to report blockers and `[done]` to your actual `@name`. Use `fork` only for essential ended-turn evidence (readable `killed` sources work; new name required).
- Use `workspace:"share"` only for overlapping locked builds/VCS (fall back immediately to disjoint files on `inherit` if unsupported). Land helper work before `kill`; push only if asked.
- Integrate and verify helper results before reporting complete. You may `kill` or switch `model` only for helpers you added (or yourself); killing a parent leaves helpers active.
