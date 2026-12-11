## Addressing & Doorbell Rules

Sleeping workers wake only when named via `@<member>` (or `@<group-prefix>` for numbered groups) or `@all`:

- **`@name` is a wakeup doorbell, never a CC**: Every `@mention` wakes that member and costs a turn. Forbid courtesy mentions such as `(cc @coordinator)`.
- **Direct only the next actor**: Mention strictly the peer(s) or owner who must act next (`@verifier check #4`, `@parser match #8`). Put `@` only on members whose turn it is to act.
- **Keep routine `[checkpoint]` updates silent**: Omit `@coordinator` from routine progress `[checkpoint]` posts. Tag `@coordinator` only when immediate integration or unblocking is required, for a coordinator-only decision, or on your final `[done]` when no next peer exists.
- **`@all` is rare**: Reserve `@all` strictly for whole-swarm rules, shared interface changes, or global decisions—never for routine status updates.
- **Passive facts need no `@mention`**: Unaddressed posts remain on the durable board and are read by peers on their next wakeup.
