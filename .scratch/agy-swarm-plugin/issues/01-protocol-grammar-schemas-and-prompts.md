# 01: Protocol grammar, schemas, and prompts

**What to build:** Browser-safe Tier 2 protocol types, mention/channel grammar, Antigravity-to-DSH name normalization, `view.json` Zod schema, `<fork_notice>` / 329-byte fork preamble builders, and Node-side system prompts under `src/packages/protocol`.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] Browser-safe `src/packages/protocol/index.ts` exports constants, Tier 2 types, `parseMentions`, `stripCode`, `seesAllChannels`, `normalizeDshSubagentName`, `SwarmOverviewViewSchema`, `buildForkNotice`, and `buildForkPreamble`.
- [x] Separate `src/packages/protocol/prompts.ts` exports full Coordinator (`/agy-swarm`), Worker (`<swarm_worker>`), Monitor, and Narrator prompt builders without leaking Node/prompt payloads into browser bundles.
- [x] Unit tests in `src/packages/protocol/tests/protocol.test.ts` cover word boundaries, code stripping, `@group`, `@#channel` / `@#main`, all 16 placeholders, reserved names, name normalization collisions, `view.json` schema validation, and `<fork_notice>` order.
- [x] `pnpm run check` passes with zero comments.
