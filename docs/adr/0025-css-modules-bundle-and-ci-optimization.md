# 0025. CSS Modules consolidation, npm bundle slimming, and CI pipeline optimization

- **Status**: Accepted
- **Date**: 2026-12-17
- **Related**: [ADR-0010](0010-subpath-imports-frontend-patterns-and-a11y-guardrails.md), [ADR-0012](0012-dsh-three-domain-layout-at-aliases-and-strict-guardrails.md), [ADR-0016](0016-release-distribution-and-market-compatibility.md), [ADR-0021](0021-client-deep-seams-feature-locality-and-zero-allowlist-testing.md)

## Context

Three bottlenecks compounded build, review, and release cost in `dsh-swarmbeat`:

1. **Client UI & CSS duplication**: `tokens.module.css` lacked shared label/surface/radius/code aliases, several CSS Modules (`SwarmGraphPanel.module.css`, `SwarmSettingsPopover.module.css`, `SwarmBoardFeed.module.css`, `SwarmBoardTab.module.css`, `SwarmSessionSection.module.css`) and TSX views (`SwarmBoardFeed.tsx`, `SwarmSettingsFields.tsx`, `SwarmPlaygroundWorkbench.tsx`) exceeded 250–400 lines, and `tsdown`'s `createClientCssPlugin` does not serialize CSS `composes:`.
2. **Oversized npm tarball**: Production builds shipped unminified JS, `[hash]_[local]` CSS Module names, `.js.map` and `.d.ts.map` sourcemaps, and unshaken top-level Zod schemas from `@shared` (such as `SwarmOverviewViewSchema` inside `lib/commands.js`).
3. **Serial / uncached GitHub Actions workflows**: `check.yml`, `candidate.yml`, and `release.yml` repeated pnpm setup boilerplate, ran full checks on non-packed doc edits, executed lint/typecheck/build/tests serially, and rebuilt DSH desktop host artifacts (`build:artifacts`) from scratch across jobs.

## Decisions

1. **Q1 — Shared `.swarmTokens` aliases, `primitives.module.css`, and `cx` helper (no `composes:`)**:
   - Expand `.swarmTokens` in `src/client/components/tokens.module.css` with semantic label, hover, platform surface, radius, and code-block aliases preserving exact DSH `--dsw-*` variable names and fallbacks.
   - Add `src/client/components/primitives.module.css` (<= 120 lines) and `cx(...)` in `src/client/components/class-names.ts`. Always import `primitives.module.css` before local `./*.module.css` in TSX components so local overrides win without CSS `composes:`.
2. **Q2 — CSS/TSX modularization and mechanical 300-line CSS guardrail**:
   - Split CSS Modules > 250 lines and large frontend TSX views into cohesive sub-components and companion stylesheets while preserving all `data-testid` hooks, ARIA semantics, keyboard focus rings, and public exports.
   - Add `scripts/verify-css-lines.ts` (`verify:css-lines`) enforcing `MAX_CSS_LINES = 300` across `src/client/` and `playground/`.
3. **Q3 — Deterministic stylesheet order and string-literal metadata marker**:
   - Sort `createClientCssPlugin` matched stylesheets deterministically in `renderChunk`: `src/client/components/tokens.module.css` first, `src/client/components/primitives.module.css` second, and remaining stylesheets lexicographically so token/primitive cascade order is build-independent.
   - Replace `STYLE_MARKER` comment `/*__DSH_SWARMBEAT_META__*/` with string literal `'"__DSH_SWARMBEAT_META__"'` in `clientConfig.outputOptions.banner` (replacing it in `renderChunk`) so Rolldown minification preserves the placeholder and keeps `swarmbeatMetadata` linkage inside `registerLegacyStyles` intact.
4. **Q4 — Minified no-map production builds with opt-in sourcemaps**:
   - Default `NODE_ENV=production` builds in `tsdown.config.ts`, `tsdown.dts.config.ts`, and `tsconfig.build.json` (`declarationMap: false`) to minified ESM/CJS output, `[hash]` CSS Module names, and `sourcemap: false`.
   - Wipe `lib/` before `pnpm run build` and clean stale `lib/*.js.map` in `createCleanStaleMapsPlugin` when `emitSourcemap` is `false` so dev sourcemaps cannot leak into `pnpm pack`. Opt in to sourcemaps, `[hash]_[local]`, and unminified JS via `NODE_ENV=development`, `--watch` (`dev:watch`), or `SWARMBEAT_SOURCEMAP=1`.
5. **Q5 — `sideEffects: ["**/*.css"]` tree-shaking and size budgets**:
   - Declare `"sideEffects": ["**/*.css"]` in `package.json` so unused top-level `@shared` Zod schemas tree-shake out of narrow entrypoints (`lib/commands.js` drops `SwarmOverviewViewSchema`), while `createClientCssPlugin` preserves CSS modules with `moduleSideEffects: 'no-treeshake'`.
   - Remove `lib/**/*.js.map` and `lib/types/**/*.d.ts.map` from `package.json#files` and `scripts/release.ts`. Enforce raw + gzip (level 9) bundle budgets in `tests/integration/bundle.test.ts` (including unanchored `@deepseek-ai/dsh-session` import verification and `apply` execution with `swarmbeatMetadata`) and a `MAX_TARBALL_BYTES` budget (`175_000` bytes) in `tests/integration/release.test.ts`.
6. **Q6 — Shared pnpm setup action, docs fast path, and parallel `check.yml`**:
   - Extract `.github/actions/setup-pnpm/action.yml` with `actions/setup-node`, `pnpm` store caching, and `--frozen-lockfile --ignore-scripts --prefer-offline`.
   - Add a `changes` job in `check.yml` so edits strictly under non-packed docs (excluding `README*`, `docs/DETAIL*`) run only `verify:no-comments` and `format:check`; run phase-1/phase-2 checks and `host-smoke` in parallel, passing `DSH_BIN` to `scripts/dsh-dev.ts` when a cached DSH binary is available.
7. **Q7 — Split `candidate.yml` `web`/`desktop` matrices and DSH artifact caching**:
   - Keep the host release list once in `candidate.yml` (`fromJSON(needs.pack.outputs.hosts)`), split `web` and `desktop` into parallel matrix jobs, cache compiled `build:artifacts` diff tarballs and Electron binaries (bypassable via `bypass_host_cache`), and deduplicate host keys in `release.yml`.

## Considered Options

- **Keep sourcemaps in the npm tarball (`files`)**: Rejected because `.js.map` and `.d.ts.map` files dominated packed size without serving runtime consumers; `SWARMBEAT_SOURCEMAP=1` and `NODE_ENV=development` preserve local debugging.
- **Use CSS Modules `composes:` instead of `cx(...)`**: Rejected because `tsdown`'s custom `lightningcss` virtual plugin outputs flat class maps and does not resolve `composes:` across files.
- **Keep `/*__DSH_SWARMBEAT_META__*/` comment marker**: Rejected because Rolldown minifies `outputOptions.banner` alongside chunk code and strips comments; a string literal placeholder survives minification reliably.

## Consequences

- Packed npm tarball drops to **147,384 bytes** with zero `.map` files; individual bundles drop to `lib/index.js` **227,906 B** (gzip **64,620 B**), `lib/client.js` **223,377 B** (gzip **55,094 B**), `lib/commands.js` **1,681 B** (gzip **829 B**), and `lib/tools.js` **167 B** (gzip **148 B**).
- `bundle.test.ts` and `release.test.ts` fail immediately if sourcemaps leak back in, if CSS class order or `swarmbeatMetadata` breaks under minification, or if bundle/tarball bytes exceed ~18% headroom budgets.
- Contributors wanting local sourcemaps or readable CSS class suffixes run `SWARMBEAT_SOURCEMAP=1 pnpm run build`, `NODE_ENV=development pnpm run build`, or `pnpm run dev:watch`.
