# 06: Web client board UI and Playground

**What to build:** DSH dynamic Web Client plugin (`src/packages/client/`) providing a compact Session Panel section, `sessionActivities` Dynamic Island source, and a strictly read-only 4-tab Right-Sidebar / floating Swarm Board (`Board`, `Members` clicking directly into worker live chat, radial `Graph`, `Overview` rendering `view.json` with empty/error/stale states) in EN/ZH with DSH CSS tokens, plus the Vite 8 four-scenario Playground (`default`, `fork`, `quota`, `stall`).

**Blocked by:** 01: Protocol grammar, schemas, and prompts, 05: DSH Host runtime, tools, /agy-swarm command, and read-only API

**Status:** done

- [x] `src/packages/client/index.ts` exports strictly `{ inject, apply }` with zero `ctx` access inside React components.
- [x] UI exposes zero post-writing controls, supports EN/ZH, keyboard tab navigation, `#seq` jump highlighting, channel/search filters, Graph hover highlighting, and worker chat opening.
- [x] RTL + `userEvent` tests in `src/packages/client/tests/client.test.tsx` and `tests/bundle.test.ts` (verifying `PLATFORM_MODULES` externality and compiled CSS Modules) pass; `pnpm run check` passes.
