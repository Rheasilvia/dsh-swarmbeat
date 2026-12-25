## Addressing

Sleeping workers wake only on `@<member>`, `@<group-prefix>`, or `@all`:

- `@name` is a wakeup doorbell, never a CC (forbid `(cc @coordinator)`). Mention only the next actor(s) who must act (`@verifier check #4`) or assigners on blockers/results.
- Reserve `@all` for swarm-wide rules or shared interface changes, never routine updates. Unaddressed posts remain on the board for peers' next wakeup.
