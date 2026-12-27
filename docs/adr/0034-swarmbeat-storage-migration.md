# 0034. Migrate SwarmBeat data by stored format and write ownership

**Status: Implemented (local macOS dual-anchor verified; Linux/Windows cross-platform CI matrix pending workflow run)** (accepted 2026-12-27; verified locally on `darwin-arm64` across JSONL, SQLite, legacy `v0.3.2`, Web, and source-built Desktop in-place `0.3 → 0.4` upgrades without reinstalling; see [Verified candidate evidence](../specs/dsh-0-3-0-4-compatibility.md#verified-candidate-evidence)).

Changing the DSH release, installing a Bundle, and changing the representation of a Board can happen independently. A Host-only upgrade can skip package installation. An installation can also finish while [the old plugin is still running](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/packages/boot/plugin-manager/src/index.ts#L1175-L1188). A package rollback does not restore a user's Boards.

## Decision

Both Host adapters use one Cordis migration service. It chooses a conversion from the stored format of each SwarmBeat component. DSH owns its Session logs, persistence database and workspace registry. SwarmBeat leaves their recovery to DSH.

- Start migration services only after Host admission. Check SwarmBeat's shared SQLite components when their storage becomes available. Run required schema changes in transactions. Keep an unused installation free of newly created databases.
- Recognize supported older formats before normal status validation, member resume checks and historical reads. A read-only visit never converts files. Acquire the Board's single-writer lease, recheck, and convert only what needs it on the first writable mount. Automatic recovery of a live unfinished swarm counts as a writable mount.
- Before rewriting, save a consistent recovery copy. Keep the last verified pre-migration backup per Board or database until another migration succeeds. Preserve all unresolved recovery material. A newer or unrecognized Board stays untouched and cannot resume or accept writes. Other Boards remain available.
- Support an in-place upgrade from 0.3 to 0.4 after the old process exits. Concurrent generations use separate homes and Board directories. A backup supports recovery of an interrupted conversion. It carries no guarantee that older software can interpret newer data.

### SQLite upgrades

Use [Umzug](https://github.com/sequelize/umzug) for the ordered forward steps of an existing SQLite component. The [storage adapter](../../src/host/persistence/sqlite/runner.ts) reads `swarmbeat_schema(component, version)` and advances the component only from the expected predecessor. This table remains the sole record of the current version. The plan starts at the stored version, so existing v1 databases need no baseline write. Both `executor` and `turn_index` remain at v1.

SwarmBeat resolves the supported path and loads Umzug only when a conversion is required. Initialization, synchronous inspection and current schemas stay on the native path. Keep the existing `node:sqlite` driver and use a dedicated connection for each conversion attempt.

The [write coordinator](../../src/host/persistence/sqlite/coordinator.ts) serializes writes and migrations by canonical database path across HostIo instances in the same runtime. Each instance waits for its own pending operations at disposal. For a conversion, acquire a separate SQLite `BEGIN IMMEDIATE` lock on `.migration/writer.lock` before taking the snapshot. Hold it through post-commit verification and backup rotation so a second migrator cannot replace a newer backup with an older one. The lock file holds no application data. It stays in place and the operating system releases the lock when the process exits.

Ordinary writes in another process can still commit to the application database during backup. Compare `PRAGMA data_version` on the migration connection before the WAL-inclusive snapshot and inside the application database's `BEGIN IMMEDIATE` transaction. Recheck the component version as well. Await all steps, version updates and target checks before committing the transaction. Steps must use the supplied connection, leave the transaction to the caller and keep external I/O outside it.

Preserve the verified snapshot and recovery rules above. Retry contention and stale snapshots within the existing retry budget. A failed step rolls back the entire chain. A failure after commit retains the recovery material and cannot undo that commit. A migration may neither change DSH-owned tables nor convert Board files. Keep the framework out of the browser bundle.

## Alternatives and consequences

Converting on installation could reduce the first open time, but [dependency scripts can be blocked](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/packages/boot/plugin-manager/tests/manager.spec.ts#L886-L908), lack the final runtime configuration and can run for a disabled Bundle. Scanning at startup could expose failures earlier, but would touch idle archives and miss Boards in other data directories. Defer background conversion until first-use cost justifies it.

This keeps the durable storage authority of [ADR-0003](0003-hybrid-tier2-disk-and-dsh-projection-sync.md) and the single-writer and legacy-read guarantees of [ADR-0032](0032-plan-c-reliability-tasks-and-explicit-roles.md). The cost is maintaining compatible readers, crash recovery and a bounded successful backup alongside unresolved recovery material.

The runtime dependency adds installation cost and needs explicit asynchronous transaction handling. The version table tracks current state without a per-step checksum history. Review each SQL change for preserved `STRICT` tables, keys, constraints and business values. A valid SQLite file can still have different constraints after a table rebuild.
