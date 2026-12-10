# 07: E2E integration, visual QA, and two-axis review

**What to build:** Full Cordis Host+Client end-to-end integration test (`tests/integration.test.ts`), rendered browser QA across desktop and mobile viewports in the Vite 8 Playground, full coverage/pack/git checks, and a two-axis `/code-review` (Standards + Spec).

**Blocked by:** 05: DSH Host runtime, tools, /agy-swarm command, and read-only API, 06: Web client board UI and Playground

**Status:** done

- [x] `tests/integration.test.ts` exercises `/agy-swarm`, spawn/fork, mentions/channels, park guard, quota/model switch, SSE/projection sync, `[done]`, and `kill` workspace cleanup on real temp disk.
- [x] Rendered Playground verified at `1440x900` and `390x844` across all 4 scenarios, 4 tabs, light/dark themes, and EN/ZH with zero console errors or overflow.
- [x] Parallel Standards + Spec `/code-review` completed and findings resolved; `pnpm run check`, `pnpm run test:coverage`, `pnpm pack --dry-run`, and `git diff --check` all pass.
