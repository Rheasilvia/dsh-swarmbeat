# 0025. CSS Modules consolidation, npm bundle slimming, and CI pipeline optimization

- **Status**: Accepted
- **Date**: 2026-12-17
- **Related**: [ADR-0010](0010-subpath-imports-frontend-patterns-and-a11y-guardrails.md), [ADR-0012](0012-dsh-three-domain-layout-at-aliases-and-strict-guardrails.md), [ADR-0016](0016-release-distribution-and-market-compatibility.md), [ADR-0019](0019-semver-compatibility-range-and-anchor-host-matrix.md), [ADR-0021](0021-client-deep-seams-feature-locality-and-zero-allowlist-testing.md)

## Context

Three bottlenecks compounded build, review, and release cost in `dsh-swarmbeat`:

1. **Client UI & CSS duplication**: `tokens.module.css` lacked shared label/hover/surface/radius/code aliases, several CSS Modules (`SwarmGraphPanel.module.css`, `SwarmSettingsPopover.module.css`, `SwarmBoardFeed.module.css`, `SwarmBoardTab.module.css`, `SwarmSessionSection.module.css`) and TSX views (`SwarmBoardFeed.tsx`, `SwarmSettingsFields.tsx`, `SwarmPlaygroundWorkbench.tsx`) exceeded 250–400 lines, and `tsdown`'s `createClientCssPlugin` does not serialize CSS `composes:`.
2. **Oversized npm tarball**: Production builds shipped unminified JS, `.js.map` and `.d.ts.map` sourcemaps (over 60% of the 484,682-byte tarball), and unshaken top-level Zod schemas from `@shared` (such as `SwarmOverviewViewSchema` inside `lib/commands.js`).
3. **Serial / uncached GitHub Actions workflows**: `check.yml`, `candidate.yml`, and `release.yml` repeated pnpm setup and parallel-runner boilerplate, ran full host checks on non-packed doc edits, executed lint/typecheck/build/tests serially, and rebuilt DSH desktop host artifacts (`build:artifacts`) from scratch across jobs.

## Decisions

1. **Q1 — Keep CSS Modules + LightningCSS (no Tailwind CSS v4), expand `.swarmTokens`, and add `primitives.module.css` + `cx(...)`**:
   - Keep CSS Modules + LightningCSS with zero new dependencies; expand `.swarmTokens` in `src/client/components/tokens.module.css` with semantic label, hover, accent-hover, platform surface, track, radius, and code-block aliases preserving DSH `--dsw-*` variable names and exact visual fallbacks.
   - Add `src/client/components/primitives.module.css` (<= 120 lines) and `cx(...)` in `src/client/components/class-names.ts`. Always import `primitives.module.css` before local `./*.module.css` in TSX components so local overrides win without CSS `composes:`.
   - Retain `lightningcss` `cssModules.pattern: '[hash]_[local]'` in both production and development so every local selector hashes uniquely.
2. **Q2 — Modularize large CSS/TSX files and enforce a 300-line CSS guardrail**:
   - Split oversized CSS Modules and frontend TSX views (`SwarmGraphPanel`, `SwarmSettingsPopover`, `SwarmBoardFeed`, `SwarmSettingsFields`, `SwarmPlaygroundWorkbench`) into cohesive sub-components and companion stylesheets while preserving `data-testid` hooks, ARIA semantics, keyboard focus rings, and public exports. `SwarmBoardTab.module.css` and `SwarmSessionSection.module.css` dropped under 250 lines through shared tokens and `primitives.module.css` without unnecessary file splits.
   - Add `scripts/verify-css-lines.ts` (`verify:css-lines`), wired into `pnpm run check`, enforcing `MAX_CSS_LINES = 300` across `src/client/` and `playground/`.
3. **Q3 — Minified no-map production builds with opt-in local debugging**:
   - Enable `minify: true` across host and client entries in `tsdown.config.ts`, set `sourcemap: emitSourcemap` (`false` by default in production) in `tsdown.config.ts` and `tsdown.dts.config.ts`, and set `"declarationMap": false` in `tsconfig.build.json`.
   - Wipe `lib/` before `pnpm run build` and clean stale `lib/*.js.map` in `createCleanStaleMapsPlugin` when `emitSourcemap` is `false`. Opt in to unminified JS + sourcemaps via `NODE_ENV=development` or `pnpm run dev:watch`, or sourcemaps only via `SWARMBEAT_SOURCEMAP=1`.
   - Replace `STYLE_MARKER` comment `/*__DSH_SWARMBEAT_META__*/` with string literal `'"__DSH_SWARMBEAT_META__"'` in `clientConfig.outputOptions.banner` so Rolldown minification preserves the placeholder and keeps `swarmbeatMetadata` linkage inside `registerLegacyStyles` intact.
   - Remove `lib/**/*.js.map` and `lib/types/**/*.d.ts.map` from `package.json#files` and `scripts/release.ts`.
4. **Q4 — Single-file client bundle, `sideEffects` tree-shaking, deterministic CSS order, and size budgets**:
   - Keep `lib/client.js` as a single self-contained CJS bundle (compatible with DSH `0.2.2-rc.5`) and keep local UI controls rather than swapping to runtime `@deepseek-ai/dsh-client-ui-primitives`.
   - Declare `"sideEffects": ["**/*.css"]` in `package.json` so unused top-level `@shared` Zod schemas tree-shake out of narrow entrypoints (`lib/commands.js` drops `SwarmOverviewViewSchema`), while `createClientCssPlugin` preserves CSS modules with `moduleSideEffects: 'no-treeshake'`.
   - Sort `createClientCssPlugin` matched stylesheets deterministically in `renderChunk`: `src/client/components/tokens.module.css` first, `src/client/components/primitives.module.css` second, and remaining stylesheets lexicographically.
   - Enforce raw + gzip (level 9) bundle budgets and CSS uniqueness assertions in `tests/integration/bundle.test.ts` and a `MAX_TARBALL_BYTES` budget (`175_000` bytes) in `tests/integration/release.test.ts`.
5. **Q5 — Shared CI actions, parallel execution, `DSH_BIN`, and DSH host caching**:
   - Extract `.github/actions/setup-pnpm/action.yml`, `.github/actions/run-checks/action.yml` (verified against `package.json#scripts.check`), and `.github/scripts/run-parallel.sh`.
   - Run `check` and `host-smoke` in parallel in `check.yml`, cache `../rc` and `../rc3`, and add `DSH_BIN` support in `scripts/dsh-dev.ts` to reuse the cached `0.3.0-rc.3` CLI in `test:pack-smoke`.
   - Declare the anchor host list once in `candidate.yml` (`fromJSON(needs.pack.outputs.hosts)`), split `clients` into parallel `web` and `desktop` matrices (retaining all 12 cross-platform GUI runs, 11 Linux profiles, 12 install-source checks, and `0.4.0-rc.1` negative compatibility), use `fetch-depth: 1` outside Linux `rc3`, cache `../cli`, `../pnpm11`, `ELECTRON_CACHE`, host pnpm store, and compiled `build:artifacts` diff tarballs (excluding `node_modules` and `.git`), and keep the `verify` build determinism check.
6. **Q6 — Release cache reuse with manual bypass**:
   - Allow `release.yml` to reuse `main`-branch immutable-SHA DSH host artifact caches (isolated from PR branches by GitHub Actions) while exposing a manual `bypass_host_cache` input on `release.yml` and `candidate.yml` to force a cold build. Deduplicate host entries in `release.yml` notes generation.
7. **Q7 — Path filtering in `check.yml`**:
   - Add a `changes` job in `check.yml` that skips `host-smoke` at job level and skips build/full test batches at step level (keeping a single `check` status check name) when edits touch only non-packed docs (`docs/**` excluding `docs/DETAIL*.md`, `.agents/**`, `AGENTS.md`, `CODING_STANDARDS.md`, `CONTRIBUTING.md`, `GLOSSARY.md`), running `verify:no-comments`, `format:check`, and `tests/integration/docs.test.ts`.

### Conflicts & Amendments

- _Amends ADR-0012 Decision 5 (`build:types` `sourcemap: true`)_: production `build:types` now defaults to `sourcemap: false` and `declarationMap: false` (opt-in via `SWARMBEAT_SOURCEMAP=1`, `NODE_ENV=development`, or `--watch`) so `.d.ts.map` files are not shipped in the npm tarball.
- _Amends ADR-0019 (6 CI matrix jobs in `candidate.yml`)_: `clients` is split into parallel `web`/`desktop` matrix jobs to eliminate serial Web/Desktop wait time (further narrowed from 2 anchors / 12 GUI runs to 1 `0.3.x` anchor / 6 GUI runs by [ADR-0026](0026-drop-dsh-0-2-compatibility.md), then expanded to dual-line `0.3`/`0.4` anchors with recalibrated bundle and `MAX_TARBALL_BYTES` budgets in [ADR-0033](0033-dsh-host-admission-and-adapters.md#bundle-and-tarball-size-budget-amendment-amends-adr-0025)).

## Considered Options

- **Adopting Tailwind CSS v4 (hybrid or full migration)**: Rejected because DSH renders plugins in a shared host DOM without Shadow DOM, official DSH plugins do not use Tailwind or `@layer`, CSS accounts for only ~1.9% of the 484,682-byte `.tgz` gzip size, and Tailwind v4 would require Preflight removal, `@layer utilities` specificity workarounds, cross-platform `@tailwindcss/oxide` native binaries, and 3-toolchain maintenance across `tsdown`, `vite`, and `vitest`.
- **Using `lightningcss` `cssModules.pattern: '[hash]'`**: Rejected because `lightningcss`'s `[hash]` hashes only the filename, collapsing every rule in a multi-selector module onto one class name. Keeping `[hash]_[local]` avoids custom post-processing for ~1 KB gzip difference.
- **Keeping sourcemaps in `package.json#files`**: Rejected because `.js.map` and `.d.ts.map` dominated packed size without serving runtime consumers; `SWARMBEAT_SOURCEMAP=1` and `NODE_ENV=development` preserve local debugging.
- **Using CSS Modules `composes:` instead of `cx(...)`**: Rejected because `tsdown`'s custom `lightningcss` virtual plugin outputs flat class maps and does not resolve `composes:` across files.
- **Keeping `/*__DSH_SWARMBEAT_META__*/` comment marker**: Rejected because Rolldown minifies `outputOptions.banner` alongside chunk code and strips comments; a string literal placeholder survives minification reliably.

## Consequences

- Packed npm tarball drops from **484,682 B** to **149,683 B** (-69.1%) with zero `.map` files; individual bundles drop to `lib/index.js` **227,906 B** (gzip **64,620 B**), `lib/client.js` **224,677 B** (gzip **57,659 B**, embedded CSS **44,931 B** / gzip **8,097 B**), `lib/commands.js` **1,681 B** (gzip **829 B**), and `lib/tools.js` **167 B** (gzip **148 B**).
- `bundle.test.ts` and `release.test.ts` fail immediately if sourcemaps leak back in, if CSS class order (`tokens` → `primitives`) or `swarmbeatMetadata` breaks under minification, if CSS Modules local selectors collide, if `SwarmOverviewViewSchema` returns to `lib/commands.js`, or if bundle/tarball bytes exceed size budgets. `workflows.test.ts` fails if `run-checks/action.yml` drifts from `package.json#scripts.check`.
- Contributors wanting local sourcemaps use `SWARMBEAT_SOURCEMAP=1 pnpm run build`; contributors wanting unminified JS + sourcemaps use `NODE_ENV=development pnpm run build` or `pnpm run dev:watch`.
