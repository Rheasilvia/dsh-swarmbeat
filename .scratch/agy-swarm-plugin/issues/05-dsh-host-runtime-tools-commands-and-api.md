# 05: DSH Host runtime, tools, /agy-swarm command, and read-only API

**What to build:** `DshAgentAdapter` (`ctx.subagents` + `ctx.on('agent/created')` + peer `ctx.agents.create` fork fallback + `ctx.workingDirectory.set` + `ctx.llm` enumeration + `agent.model.select` + `agent/turn-stopping` park guard + `agent/request-error` quota detector + `ctx.effect` monitor intervals), `AgySwarmService`, `AgentToolRegistry` + `systemPrompt` scoping, `/agy-swarm` command, `agySwarm` Session projection, and cross-platform read-only `ctx.connection.fetch` routes (snapshot, messages, graph, view, SSE).

**Blocked by:** 04: Swarm orchestrator and 4 scenarios

**Status:** done

- [x] Non-swarm Sessions see zero Swarm tools and zero Swarm system prompt sections; `/agy-swarm` activates Swarm for that root Session only.
- [x] Workers deny built-in `subagent*` and `team_task_*` tools; `swarm_wait` calls `exec.concludeTurn()` on successful park.
- [x] Root Session persists `plugin:agy-swarm/state` records and streams `agySwarm` projections; `ctx.connection.fetch` exposes strictly read-only GET/SSE endpoints (`405` on non-GET/HEAD).
- [x] Host tests in `src/packages/host/tests/host.test.ts` pass against Cordis + mock DSH services; `pnpm run check` passes.
