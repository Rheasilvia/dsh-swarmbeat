# 04: Swarm orchestrator and 4 scenarios

**What to build:** `SwarmOrchestrator` and the `SwarmAgentAdapter` seam implementing all 4 tools (`swarm`, `post_message`, `read_board`, `swarm_wait`), all 7 local `swarm` actions, Coordinator 1-turn board-tool unlock gate, Narrator `post_message` hard block, sharded `n`/`tasks` worker creation, `added_by` ACLs, permanent `kill` name locks, quota pause + model-switch resume, `revive` of `stopped` members, Monitor stall ticks, `[done]` completion, and a deterministic `ScriptedSwarmAdapter` running all 4 protocol scenarios.

**Blocked by:** 02: Tier 2 board and workspace isolation, 03: Wake engine and park guard

**Status:** done

- [x] `executeTool` enforces Coordinator 1-turn unlock, Narrator read-only block, `maxLiveWorkers`, self-switch `model` requirement, and `added_by` ACLs.
- [x] `fork` copies source history, prepends `<fork_notice>` + 329-byte preamble, and isolates fresh vs forked workers.
- [x] Deterministic tests in `src/packages/swarm/tests/` verify unit contracts plus all 4 scenarios (`default`, `fork`, `quota`, `stall`); `pnpm run check` passes.
