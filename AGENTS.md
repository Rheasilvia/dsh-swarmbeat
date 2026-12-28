# AGENTS.md

`dsh-swarmbeat` is a TypeScript DeepSeek Harness plugin bundle implementing Antigravity Native Swarm orchestration.

## Git branches

Use `dev/<topic>` for development and specifications, `fix/<topic>` for bug fixes, `test/<topic>` for dedicated testing and experiments, and `release/<version>` (without `v`, e.g. `release/0.1.9`) for release preparation and integration before merging into `main`. See [branch naming](CONTRIBUTING.md#branch-naming).

## Agent skills

### Swarm protocol

Use [swarm-protocol](.agents/skills/swarm-protocol/SKILL.md) for activation, permissions, wake delivery, stalls and lifecycle regressions (and read-only live session triage). Follow [ADR-0035](docs/adr/0035-swarm-activation-and-session-history.md) for `/swarmit`, `/beat` alias retirement, command-event live refresh, and historical Turn indexing, [ADR-0033](docs/adr/0033-dsh-host-admission-and-adapters.md) for DSH `0.3`/`0.4` host admission and isolated providers, and [ADR-0034](docs/adr/0034-swarmbeat-storage-migration.md) for format-driven storage migration. Follow [ADR-0036](docs/adr/0036-explicit-board-delivery.md) for explicit delivery and wake eligibility and [ADR-0037](docs/adr/0037-private-workspace-ownership.md) for private roots, handoff and release. The older commands in ADR-0005, ADR-0006, ADR-0013, ADR-0015, and ADR-0023 describe historical sessions.

### Release and integration

Use [swarm-ui](.agents/skills/swarm-ui/SKILL.md) for artwork and client review, [dsh-integration-test](.agents/skills/dsh-integration-test/SKILL.md) for isolated Web and Electron runs, [dsh-compatibility](.agents/skills/dsh-compatibility/SKILL.md) for host changes and [project-docs](.agents/skills/project-docs/SKILL.md) for bilingual guides. Use [release](.agents/skills/release/SKILL.md) to verify one local candidate. All six skills are contributor tools and stay outside the plugin package.

### Issue tracker

Keep local issues and draft specs in `.scratch/`. Commit shared specifications under `docs/specs/`. See [the local tracker guide](docs/agents/issue-tracker.md).

### Triage labels

Default five canonical triage roles (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context (`GLOSSARY.md` + `docs/adr/` at the repo root). See `docs/agents/domain.md`.

## Model context

Prefer the smallest surface that solves the problem. Follow [ADR-0038](docs/adr/0038-model-context-budget.md).

1. Start with the tool schema. Put parameters, required fields and concise usage there. Enforce constraints in the host and return actionable errors. Keep tool definitions scoped to the role.
2. Put occasional workflows, examples and recovery procedures in an on-demand role skill. Check the fallback when a host cannot load skills.
3. Change the system prompt last. Reserve it for an essential role boundary or decision needed on every turn. Keep variable evidence in tool results or one-time assignments. Avoid repeating arguments, tool descriptions or skill content in the prompt.

Treat every increase as a design change. Record the failed behavior, why a schema or skill cannot fix it, the affected roles and before/after counts. Remove redundant text first. Keep both the static prefix and the full request small. An increase needs explicit justification and review, even under a size ceiling. Never raise a ceiling just to pass CI. Run the role, prompt and schema tests under `tests/host/agent` for all variants. Measure actual request payloads when changing what the model receives.

## Architecture & Module Boundaries

- Three-domain DSH layout under `src/`:
  - `src/{index,tools,commands}.ts`: thin top-level DSH host entry points delegating into `@host`, `@host/tools`, and `@host/commands`.
  - `src/shared/`: pure isomorphic leaf modules (protocol types, constants, role policy, member lifecycle, mentions, tasks, stage, replay, and Zod schemas under `schemas/`) exposed via `@shared`. Must never import `node:*`, `react`, `src/host/`, `src/client/`, `playground/`, or `tests/`.
  - `src/host/`: Node runtime backend organized into engine domains (`agent/` holding host-only LLM contract assets `{prompts,skills,tools}/` with zero Node built-ins, `platform/`, `persistence/` structured as isolated storage domains `core/` (`diagnostics`, `files`) → `board/` (`log`, `events`, `parser`, `metadata`, `reader`, `lock`) + `sqlite/` (`io`, `executor`) behind `@host/persistence`, `board/` with `{messaging,roster,tasks,stage}/`, `workspace/`, `wake/`, `swarm/` with `{commands,members,tasks,stage}/`) and outer host modules (`adapter/` with `{fork,members,spawn}/`, `plugins/`, `service/` owning `ports.ts`, `service.ts`, `mount.ts`, `cache.ts`, and pure port-injected `executor.ts` with zero `node:fs`/`node:sqlite`/`http/` imports, `http/` depending inward on `service/` ports for all HTTP/SSE routes (`api.ts`, `executor.ts`, `response.ts`, `stage.ts`, `sse/{protocol,stream}.ts`) with zero direct persistence imports, and `index.ts` as the single Composition Root wiring `HostIoService`, `AgySwarmService`, and HTTP routes alongside `compat.ts`, `projection.ts`, `config.ts`, `tools.ts`, `commands.ts`). Enforces a unidirectional engine DAG (`agent` / `platform` → `persistence` → `board`/`workspace` → `wake` → `swarm` → `service` ← `http` ← `index.ts`).
  - `src/client/`: browser-only dynamic client plugin organized in six unidirectional layers: `domain/` (cross-feature pure modules only, including `locales/` and `suggestions/`) → `state/` (`board-sync/` with `transport/{leader,sse}/` and `preferences/`, each behind an explicit `index.ts` seam) → `hooks/` → `components/` → `features/` (`board/`, `overview/`, `stage/` with `{artifacts,viewers,pip,chrome}/`, `graph/` with `{layout,replay}/`, `chat/` with `turn/`, `session/` with `settings/`, owning single-feature pure `.ts` modules with a strict cross-feature DAG: `stage`/`graph`/`chat`/`session` are leaf features, `overview` → `stage`, `board` → `overview`/`stage`/`graph`) → `dsh/` (`apply.ts` plus `slots/` and `bridges/`). `domain/` and `state/` must remain React-free; `src/client/` must never import `node:*` or `src/host/`.
- Client plugin export discipline & assets: `src/client/index.ts` builds directly into `lib/client.js` and exports only what Cordis dynamic loading requires (`inject`, `apply`); internal seams `@client/{sync,prefs,ui}` serve `playground/` and tests only. Browser components never import `ctx` directly and receive data via props. Plugin icon lives at `assets/icon.svg`.
- Tests & playground isolation: all tests live under `tests/{shared,host,client,playground,integration}/`, with shared scenario fixtures at `tests/fixtures/swarm-scenarios/` (`@fixtures/swarm-scenarios`). Standalone UI preview lives in `playground/` (`@playground/*`) and may import only `@shared`, `@client/{sync,prefs,ui}`, and `@fixtures/*` (never `src/client/index.ts`, `src/client/dsh/`, or `src/host/`).
- Path aliases, `.d.ts` bundling & guardrails: use `@` path aliases defined in `tsconfig.json` (`@shared`, `@host/*`, `@client/*`, `@playground/*`, `@scripts/*`, `@fixtures/*`); deep relative paths (`../..` and `../../**`) are forbidden repo-wide and all parent relative paths (`..` and `../**`) are forbidden in `src/client/` and `playground/` by `.oxlintrc.json` and `scripts/verify-import-paths.ts`. `src/**/*.{ts,tsx}` files are capped at `max-lines: 400` by `.oxlintrc.json`. `.dependency-cruiser.cjs` enforces explicit public entrypoint boundaries (including `state/{board-sync,preferences}/index.ts`) with zero test allowlists across `src/{shared,host,client}/`, runtime isolation, and unidirectional engine/client/feature DAGs; `scripts/verify-naming.ts` checks directory-stutter hygiene across `src/{host,shared,client}/` and `playground/` (resolving `src/` to its parent directory), `scripts/verify-css-lines.ts` (`verify:css-lines`) enforces a 300-line cap on `.css` files under `src/client/` and `playground/`, `scripts/verify-client-styles.ts` (`verify:client-styles`) plus `tsdown.config.ts` enforce `tokens.module.css` / `primitives.module.css` import order, no CSS `composes:`, single-source `--dsw-*`/color tokens in `tokens.module.css`, no `[data-testid]` CSS selectors, and primitives reuse, and `scripts/verify-client-tests.ts` (`verify:client-tests`) bans `data-testid` attributes/queries, keyboard/input `fireEvent`, and interactive `querySelector` in client/playground/E2E tests. `pnpm run build:types` bundles `lib/types/` via `tsdown` (`emitDtsOnly: true`) so published `.d.ts` files retain zero unresolved `@` aliases.
- Frontend view discipline: keep view components declarative via headless hooks and scoped dual contexts (`State` + `Actions`) instead of deep prop drilling, isolate DSH slot mounts in `SlotErrorBoundary` with `resetKeys`, source semantic colors/radii and `light-dark(...)` dark-mode fallbacks exclusively from `tokens.module.css` (`.swarmTokens`), compose shared layout/utility classes from `@client/components/primitives.module.css` via `cx` (`@client/components/cx.ts`) imported before local `*.module.css` (never CSS `composes:`), meet WCAG 2.2 Level AA contrast (>= 4.5:1), Label in Name (SC 2.5.3), and >= 24×24px hit areas (SC 2.5.8), and verify interactive views with semantic RTL queries (`getByRole` / `userEvent`, zero `data-testid`) and `expectNoA11yViolations` (`axe-core`).

## Mechanical Enforcement Table

| Rule                                                                                                                                                  | Enforced by                                                                                                                                                                  | Local / CI / Pre-commit                                                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Zero code comments across `.ts/.tsx/.js/.mjs/.cjs/.css/.html/.svg`                                                                                    | `scripts/verify-no-comments.ts` (`verify:no-comments`)                                                                                                                       | `pnpm run check`, `.github/actions/run-checks/action.yml`, `.husky/pre-commit` |
| Filename casing and no directory-stutter naming                                                                                                       | `scripts/verify-naming.ts` (`verify:naming`)                                                                                                                                 | `pnpm run check`, `.github/actions/run-checks/action.yml`, `.husky/pre-commit` |
| CSS files under `src/client/` and `playground/` at most 300 lines                                                                                     | `scripts/verify-css-lines.ts` (`verify:css-lines`)                                                                                                                           | `pnpm run check`, `.github/actions/run-checks/action.yml`, `.husky/pre-commit` |
| Shared CSS import order, no `composes:`, primitives reuse, single-source `--dsw-*`/colors in `tokens.module.css`, no `[data-testid]` CSS selectors    | `src/client/ui.ts` preload, `tsdown.config.ts` (`createClientCssPlugin`), `scripts/verify-client-styles.ts` (`verify:client-styles`), `tests/integration/guardrails.test.ts` | `pnpm run check`, `.github/actions/run-checks/action.yml`, `.husky/pre-commit` |
| Zero `data-testid` in `src/client/` & `playground/`; no `*ByTestId`, `fireEvent` keyboard/input, or interactive `querySelector` in client/E2E tests   | `scripts/verify-client-tests.ts` (`verify:client-tests`), `tests/integration/guardrails.test.ts`                                                                             | `pnpm run check`, `.github/actions/run-checks/action.yml`, `.husky/pre-commit` |
| No `../..` deep relative paths repo-wide; no `../` parent relative paths in `src/client/` or `playground/` (TS, dynamic `import()`, `require()`, CSS) | `.oxlintrc.json` (`no-restricted-imports`), `scripts/verify-import-paths.ts` (`verify:import-paths`), `tests/integration/guardrails.test.ts`                                 | `pnpm run check`, `.github/actions/run-checks/action.yml`, `.husky/pre-commit` |
| Three-domain isolation, unidirectional engine/client/feature DAGs, explicit public entrypoints                                                        | `.dependency-cruiser.cjs` (`lint:boundaries`)                                                                                                                                | `pnpm run check`, `.github/actions/run-checks/action.yml`, `.husky/pre-commit` |
| Strict TypeScript (no `any`), React 19/a11y lint (no derived-state effects, constructed contexts, index keys), 400-line cap on `src/**/*.{ts,tsx}`    | `tsconfig.json` (`typecheck`), `.oxlintrc.json` (`lint`)                                                                                                                     | `pnpm run check`, `.github/actions/run-checks/action.yml`, `.husky/pre-commit` |
| Bundle raw/gzip-9 and packed `.tgz` size budgets, CSS selector uniqueness, workflow & doc parity                                                      | `tests/integration/{bundle,release,workflows,docs}.test.ts` (`test`)                                                                                                         | `pnpm run check`, `.github/actions/run-checks/action.yml`, `.husky/pre-commit` |

## Zero-Comment Policy (Strict)

- **All code files MUST contain zero comments.** Never write `//`, `/* */`, `/** */`, CSS `/* */`, or HTML/SVG `<!-- -->` comments anywhere in `.ts`, `.tsx`, `.js`, `.mjs`, `.cjs`, `.css`, `.html`, or `.svg` files.
- Express intent through clear domain naming (matching `GLOSSARY.md`), strict TypeScript types, discriminated unions, and small single-purpose functions.
- Enforced mechanically by `pnpm run verify:no-comments`.

## Type Safety, Testing & Tooling

- Follow the strict compiler settings in `tsconfig.json` and review standards in `CODING_STANDARDS.md`. Never use `any`; narrow `unknown` at I/O boundaries with Zod or explicit type guards.
- Follow React 19, Vite 8, CSS Modules (`*.module.css`), WCAG accessibility, and React Testing Library (`getByRole` / `userEvent`) best practices.
- `pnpm run build` wipes `lib/` and requires `[hash]_[local]` CSS Module names (`lightningcss` `[hash]` hashes filenames only); see [tsdown.config.ts](tsdown.config.ts) and [ADR-0025](docs/adr/0025-css-modules-bundle-and-ci-optimization.md) for flags and budgets.
- Coupled contract tests (under `tests/integration/`): `.github/**` → `workflows.test.ts`, docs/README/`.agents/` → `docs.test.ts`, `tsdown*.ts`/`package.json#files` → `bundle.test.ts` and `release.test.ts`.
- Run `pnpm run check` (defined in `package.json`) before considering any change complete.
