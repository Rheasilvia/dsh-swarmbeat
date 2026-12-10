# 02: Tier 2 board and workspace isolation

**What to build:** Durable append-only `Board` (`board.jsonl` with channel control records, strict 15-field `members.json`, external `runtime.json`, historical channel/subscription replay, dynamic read-time mention derivation, 64 KiB write cap, 10 KiB cursor paging, read-only status/graph snapshots, and atomic `view.json` I/O) plus `WorkspaceManager` (`inherit`, `share`, `branch` git worktree with copy fallback, and owned-only cleanup).

**Blocked by:** 01: Protocol grammar, schemas, and prompts

**Status:** done

- [x] `Board` persists zero derived mention fields on disk, uses no `channels.json`, and keeps `members.json` strictly limited to the 15 native fields.
- [x] Rejected posts never consume a `seq`; `read` advances `last_read_seq` only over returned messages; torn final JSONL lines are tolerated on reload.
- [x] `WorkspaceManager` supports `inherit`, `share` (excluding `.git`, `node_modules`, `dataDir`), and `branch` (`git worktree add --detach` with copy fallback) and never removes `inherit` on cleanup.
- [x] Unit tests in `src/packages/board/tests/board.test.ts` and `src/packages/workspace/tests/workspace.test.ts` verify all behaviors against temp directories and real temp git repos; `pnpm run check` passes.
