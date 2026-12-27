# 0034. Migrate SwarmBeat data by stored format and write ownership

**Status: Implemented** (accepted 2026-12-27; verified locally on `darwin-arm64` with candidate `978fbf6`, archive SHA-256 `bdc61825b1362af1ebf76cc8fa72ef051a800b7dadb4566c7d4f0cc757a1e8f4`, including JSONL, SQLite, legacy `v0.3.2`, Web, and source-built Desktop in-place `0.3 → 0.4` upgrades without reinstalling; see [Verified candidate evidence](../specs/dsh-0-3-0-4-compatibility.md#verified-candidate-evidence)).

Changing the DSH release, installing a Bundle, and changing the representation of a Board can happen independently. A Host-only upgrade can skip package installation. An installation can also finish while [the old plugin is still running](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/packages/boot/plugin-manager/src/index.ts#L1175-L1188). A package rollback does not restore a user's Boards.

## Decision

Both Host adapters use one Cordis migration service. It chooses a conversion from the stored format of each SwarmBeat component. DSH owns its Session logs, persistence database and workspace registry. SwarmBeat leaves their recovery to DSH.

- Start migration services only after Host admission. Check SwarmBeat's shared SQLite components when their storage becomes available. Run required schema changes in transactions. Keep an unused installation free of newly created databases.
- Recognize supported older formats before normal status validation, member resume checks and historical reads. A read-only visit never converts files. Acquire the Board's single-writer lease, recheck, and convert only what needs it on the first writable mount. Automatic recovery of a live unfinished swarm counts as a writable mount.
- Before rewriting, save a consistent recovery copy. Keep the last verified pre-migration backup per Board or database until another migration succeeds. Preserve all unresolved recovery material. A newer or unrecognized Board stays untouched and cannot resume or accept writes. Other Boards remain available.
- Support an in-place upgrade from 0.3 to 0.4 after the old process exits. Concurrent generations use separate homes and Board directories. A backup supports recovery of an interrupted conversion. It carries no guarantee that older software can interpret newer data.

## Alternatives and consequences

Converting on installation could reduce the first open time, but [dependency scripts can be blocked](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/packages/boot/plugin-manager/tests/manager.spec.ts#L886-L908), lack the final runtime configuration and can run for a disabled Bundle. Scanning at startup could expose failures earlier, but would touch idle archives and miss Boards in other data directories. Defer background conversion until first-use cost justifies it.

This keeps the durable storage authority of [ADR-0003](0003-hybrid-tier2-disk-and-dsh-projection-sync.md) and the single-writer and legacy-read guarantees of [ADR-0032](0032-plan-c-reliability-tasks-and-explicit-roles.md). The cost is maintaining compatible readers, crash recovery and a bounded successful backup alongside unresolved recovery material.
