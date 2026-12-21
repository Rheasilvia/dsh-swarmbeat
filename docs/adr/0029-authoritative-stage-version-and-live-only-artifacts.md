# 0029. Authoritative `stageVersion` and live-only Stage artifacts

- **Status**: Accepted
- **Implementation**: Implemented
- **Date**: 2026-12-21
- **Amends**: [ADR-0028](0028-role-scoped-prompt-suggestions-and-live-swarm-stage.md)

## Context

In `v0.2.1`, the host added live and load-time pruning (`handleTargetMissing`) plus optional `fileMissing` state for explicit deliverables while keeping `workspaceReleased` entries for unmerged released workspaces. However, `BoardSyncStore` on the client still merged incoming **Swarm Stage** snapshots additively (`mergeStageSnapshots`) to defend against concurrent HTTP `/api/agy-swarm/stage` responses arriving after newer SSE `event: stage` frames. That mismatch caused three user-visible defects:

1. Deleted temporary screenshots (for example `参考小说/原文摘存/截图缓存/.../*.webp`) were pruned from `stage.json` on the host yet lingered permanently in open browser tabs because the client union never removed entries absent from an incoming snapshot.
2. Changes that did not bump an artifact's `revision` or `updatedAt` (such as `fileMissing` toggles and `explicit` promotions) were silently ignored by the client merge comparator.
3. Retaining `fileMissing` and `workspaceReleased` placeholder cards — plus unlinked `reel.frames` absent from `stage.artifacts` — contradicted the expectation that the artifact list reflects only files that currently exist on disk and live loopback previews.

## Decisions

### 1. Persist monotonic `stageVersion` as the single authoritative ordering signal

- Persist an optional monotonically increasing integer `stageVersion` (**Stage Snapshot Version**) in `stage.json` (defaulting to `0` for legacy manifests) and emit it on every `StageSnapshot`.
- Increment `stageVersion` before persisting and broadcasting every manifest mutation (`upsert`, `promoteExplicit`, `handleTargetMissing`, `refreshReleaseState`, and writable startup reconciliation), so ordering survives host restarts without resetting to zero.
- Emit the initial SSE `event: stage` frame on `/api/agy-swarm/events` whenever `artifacts.length > 0 || stageVersion > 0`, ensuring clients reconnecting after the last artifact is pruned converge to an empty list.
- Replace snapshots authoritatively in `BoardSyncStore` (`stream_stage`, `full_load_ok`, and `catch_up_ok`) whenever `stageVersion` is carried: discard stale lower-version responses and replace the full artifact list on equal-or-higher versions. Retain the legacy union fallback strictly when neither snapshot carries `stageVersion`.

### 2. Enforce a strict live-only artifact invariant

- `stage.artifacts` contains only currently readable on-disk **Stage Artifacts** (`inherit`, live `share`/`branch`, or merged root files after worker **Kill**) and `localhost` previews.
- Remove any missing file from `stage.json` regardless of `explicit` provenance across `inherit` and live isolated workspaces (clearing its watcher `explicitTargets` entry), and prune unmerged released isolated-workspace entries when no root file exists.
- Stop backfilling non-existent `reel.frames` in `reconcileOverviewReel`, and filter unlinked `reel.frames` absent from `stage.artifacts` out of `curateOverviewReelEntries` so the **Reel** strictly highlights live artifacts.
- Keep `fileMissing?: boolean` and `workspaceReleased: boolean` in the wire/manifest schema purely for backward compatibility with older `stage.json` files (Host never writes `fileMissing` and always emits `workspaceReleased: false`), remove dead static placeholder UI branches and `stage.missingBadge`, and preserve transient HTTP `404`/`410` preview fallbacks for the brief window before a deletion frame arrives.

### 3. Expand passive-watch cache and temp directory filtering

- Extend `isPassiveIgnoredStageTarget` (passive discovery and legacy non-explicit startup pruning only; explicit `stage_artifact` calls remain unrestricted) with English `cache`, `caches`, `scratch`, `*_cache`, `*-cache` and Chinese `缓存`, `临时`, `*缓存`, `临时*`, `*临时`, while keeping business names such as `缓存架构设计` allowed.

## Considered Options

- **Keep additive client merging**: Rejected because deletions can never propagate to already-open tabs without tombstones or authoritative snapshot replacement.
- **Memory-only host sequence counter**: Rejected because counters reset across host restarts and would cause open clients to drop post-restart updates as stale unless paired with an extra instance ID handshake.
- **Unconditional unversioned client replacement**: Rejected because a slow HTTP `/stage` fetch completing after a newer SSE frame would roll back live updates and violate concurrent race safety.
- **Retain `fileMissing` / `workspaceReleased` ghost entries**: Rejected because users expect deleted files and discarded workspaces to disappear from the artifact list immediately.

## Consequences

- Open Web and Desktop tabs converge immediately to `stage.json` on creation, edit, deletion, explicit promotion, reconnect, and restart, including emptying down to zero artifacts.
- Existing `stage.json` manifests upgrade lazily on load without migration scripts, and transient HTTP `404`/`410` viewer fallbacks remain intact during debounce windows.
