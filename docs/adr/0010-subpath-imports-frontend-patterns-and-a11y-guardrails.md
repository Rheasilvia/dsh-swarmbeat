# ADR 0010: Standard Subpath Imports, Frontend Design Patterns, Scoped CSS Tokens, and A11y Guardrails

- **Status**: Accepted
- **Date**: 2026-12-10

## Context

Wave 2 established the six-layer internal layout under `src/packages/client/lib/` (`domain/` -> `state/` -> `primitives/` -> `views/` -> `dsh/`, plus isolated `playground/`), versioned UI preference stores, and virtualized board rendering. Three structural friction points remained:

1. **Deep Relative Imports & Publishing Safety**: 80 imports across `src/` and `playground/src/` used 2–4 level relative paths (`../../../../protocol/index.ts`, `../../src/packages/client/...`), reducing refactor resilience without violating `tsconfig` path/declaration invariants (`tsc -p tsconfig.build.json` emits `lib/types/` directly for package distribution).
2. **Orchestrator Weight & Prop Drilling**: `SwarmBoardTab` (425 LOC) passed 18 props into `SwarmBoardFeed`; `SwarmGraphPanel` (492 LOC) combined replay reducer state, timer side effects, canvas wiring, and inspector chrome; `dsh/mount.ts` (516 LOC) assembled every DSH slot imperatively; and `SlotErrorBoundary` lacked `resetKeys` auto-recovery or a manual retry action.
3. **Scoped CSS Tokens & Mechanical Guardrails**: Semantic `--dsw-*` fallback hex values were duplicated across CSS Modules (with `#ffffff` hardcoded in `SwarmGraphPanel.module.css`), narrow DSH right-sidebar widths lacked `@container` queries, and automated `axe-core` A11y scanning and import depth lint checks were absent from `pnpm run check`.

## Decisions

1. **Node/TS Native `package.json` `"imports"` (`#`) with Conditional Cross-Package Mapping**:
   - Declare standard `#` subpath imports in `package.json`:
     - Cross-package entrypoints (`#protocol`, `#protocol/prompts`, `#board`, `#wake`, `#workspace`, `#swarm`, `#host`) map conditionally via `{ "source": "./src/...", "types": "./lib/types/...", "default": "./src/..." }`.
     - Internal client layers map extensionlessly via `#client/{domain,state,primitives,views,dsh,playground}/*` (`*.ts` / `["*.tsx", "*.ts"]` + `*.module.css` to satisfy TypeScript's `rewriteRelativeImportExtensions` `TS2877`) and internal subpaths `#client/{prefs,preview,sync,testing}`.
   - Enable `"customConditions": ["source"]` in `tsconfig.json`, matching `enhancedResolveOptions.conditionNames` in `.dependency-cruiser.cjs`, and async `#` resolution inside `tsdown.config.ts` `createClientCssPlugin`.
   - Enforce `"no-restricted-imports": ["error", { "patterns": [{ "group": ["../../*"] }] }]` in `.oxlintrc.json`.

2. **Targeted Frontend Design Patterns**:
   - **Scoped Dual Context + Headless Hook (`SwarmBoardTab`)**: Split `BoardStateContext` and `BoardActionsContext` inside `views/board/BoardViewContext.tsx` backed by headless `useBoardController.ts`, eliminating 18-prop drilling into `SwarmBoardFeed`, `SwarmMembersPane`, and `SwarmOverviewPane` without triggering callback-consumer re-renders during search typing.
   - **Headless Hook + Inspector Sub-Component (`SwarmGraphPanel`)**: Extract `useGraphReplay.ts` (playback reducer, prefs sync, timer loop, timeline/preview derivation) and `SwarmGraphInspector.tsx` (preview bar + legend).
   - **Declarative Registry Modules (`dsh/mount.ts`)**: Decompose `mount.ts` into `slot-types.ts`, `register-sidebar-slots.ts`, `register-activity-source.ts`, `register-chat-slots.ts`, and `register-run-panel.ts`.
   - **Resilient Error Boundary (`SlotErrorBoundary`)**: Support `resetKeys` (`Object.is` shallow element diff), `onReset`, `(error, reset) => ReactNode` fallback callbacks, and an accessible retry button (`slot.retry`) bound to `[sessionId]`, `[swarmId]`, and `[sessionId, node]` in DSH slots.

3. **Scoped CSS Token Surface & Container Queries**:
   - Introduce `src/packages/client/lib/primitives/tokens.module.css` (`.swarmTokens`) mounted on component root surfaces so `--swarm-*` aliases evaluate `--dsw-*` variables within the nearest host theme subtree (preserving nested `[data-theme="dark"]` containers instead of prematurely freezing `:root` fallbacks), and add `@container` narrow-sidebar breakpoints on `SwarmBoardTab` and `SwarmGraphPanel`.

4. **Automated `axe-core` Verification & `AGENTS.md` Guardrails**:
   - Install `axe-core` in `devDependencies` (kept out of production `lib/client.js`) and assert zero WCAG/ARIA violations via `expectNoA11yViolations` across core primitives and views.
   - Record `#` import conventions and declarative view/A11y expectations in `AGENTS.md`. Keep `GLOSSARY.md` focused purely on domain terms.

## Consequences

- Cross-package and cross-layer imports resolve uniformly across Node 24, TS 6, Vite 8, Vitest 4, Rolldown, `oxlint`, and `dependency-cruiser` from one manifest (`package.json`), while `pnpm run check` mechanically rejects deep relative imports and A11y regressions.
- Interactive views remain declarative, resilient to transient render errors across session switches, and adaptable to narrow host sidebars.
