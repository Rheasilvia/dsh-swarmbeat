# AGENTS.md

`dsh-swarmbeat` is a TypeScript DeepSeek Harness plugin bundle implementing Antigravity Native Swarm orchestration.

## Agent skills

### Swarm protocol

Use [swarm-protocol](.agents/skills/swarm-protocol/SKILL.md) for activation, permissions, wake delivery and lifecycle regressions. Follow [ADR-0015](docs/adr/0015-beat-command-and-legacy-session-history.md) for `/beat`. The old command in ADR-0005, ADR-0006 and ADR-0013 describes historical sessions.

### Release and integration

Use [swarm-ui](.agents/skills/swarm-ui/SKILL.md) for artwork and client review, [dsh-integration-test](.agents/skills/dsh-integration-test/SKILL.md) for isolated Web and Electron runs, [dsh-compatibility](.agents/skills/dsh-compatibility/SKILL.md) for host changes and [project-docs](.agents/skills/project-docs/SKILL.md) for bilingual guides. Use [release](.agents/skills/release/SKILL.md) to verify one local candidate. All six skills are contributor tools and stay outside the plugin package.

### Issue tracker

Local markdown files in `.scratch/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five canonical triage roles (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context (`GLOSSARY.md` + `docs/adr/` at the repo root). See `docs/agents/domain.md`.

## Architecture & Module Boundaries

- Three-domain DSH layout under `src/`:
  - `src/{index,tools,commands}.ts`: thin top-level DSH host entry points delegating into `@host`, `@host/tools`, and `@host/commands`.
  - `src/shared/`: pure isomorphic leaf modules (protocol types, constants, role policy, member lifecycle, mentions, prompt builders, wire schemas) exposed via `@shared` and `@shared/prompts`. Must never import `node:*`, `react`, `src/host/`, `src/client/`, `playground/`, or `tests/`.
  - `src/host/`: Node runtime backend organized into engine domains (`board/`, `workspace/`, `wake/`, `swarm/` including `orchestrator/`) and outer host modules (`adapter/`, `plugins/`, `service.ts`, `http-api.ts`, `projection.ts`, `config.ts`, `index.ts`, `tools.ts`, `commands.ts`). Enforces a unidirectional engine DAG (`board`/`workspace` → `wake` → `swarm` → outer host).
  - `src/client/`: browser-only dynamic client plugin organized in six unidirectional layers: `domain/` → `state/` → `hooks/` → `components/` → `features/` (`board/`, `graph/`, `chat/`, `session/`) → `dsh/`. `domain/` and `state/` must remain React-free; `src/client/` must never import `node:*` or `src/host/`.
- Client plugin export discipline & assets: `src/client/index.ts` builds directly into `lib/client.js` and exports only what Cordis dynamic loading requires (`inject`, `apply`); internal seams `@client/{sync,prefs,ui}` serve `playground/` and tests only. Browser components never import `ctx` directly and receive data via props. Plugin icon lives at `assets/icon.svg`.
- Tests & playground isolation: all tests live under `tests/{shared,host,client,playground,integration}/`, with shared scenario fixtures at `tests/fixtures/swarm-scenarios/` (`@fixtures/swarm-scenarios`). Standalone UI preview lives in `playground/` (`@playground/*`) and may import only `@shared`, `@client/{sync,prefs,ui}`, and `@fixtures/*` (never `src/client/index.ts`, `src/client/dsh/`, or `src/host/`).
- Path aliases, `.d.ts` bundling & guardrails: use `@` path aliases in `tsconfig.json` (`@shared`, `@shared/prompts`, `@host`, `@host/{tools,commands,adapter,board,wake,workspace,swarm}`, `@client`, `@client/{sync,prefs,ui}`, `@client/{domain,state,hooks,components,features,dsh}/*`, `@fixtures/swarm-scenarios`, `@fixtures/*`, `@playground/*`). Deep relative paths (`../../*`) are forbidden and `src/**/*.{ts,tsx}` files are capped at `max-lines: 400` by `oxlint`. `.dependency-cruiser.cjs` enforces explicit public entrypoint allowlists (`tests/client/unit/` is allowlisted for direct testing of `domain/`, `state/`, `hooks/`, and `board`/`graph` controllers/reducers), runtime isolation, and unidirectional DAGs. `pnpm run build:types` bundles `lib/types/` via `tsdown` (`rolldown-plugin-dts` `emitDtsOnly: true`) so published `.d.ts` files retain zero unresolved `@` aliases.
- Frontend view discipline: keep view components declarative via headless hooks and scoped dual contexts (`State` + `Actions`) instead of deep prop drilling, isolate DSH slot mounts in `SlotErrorBoundary` with `resetKeys`, source semantic colors from `tokens.module.css` (`.swarmTokens`), and verify interactive views with `expectNoA11yViolations` (`axe-core`).

## Zero-Comment Policy (Strict)

- **All code files MUST contain zero comments.** Never write `//`, `/* */`, `/** */`, CSS `/* */`, or HTML/SVG `<!-- -->` comments anywhere in `.ts`, `.tsx`, `.js`, `.mjs`, `.cjs`, `.css`, `.html`, or `.svg` files.
- Express intent through clear domain naming (matching `GLOSSARY.md`), strict TypeScript types, discriminated unions, and small single-purpose functions.
- Enforced mechanically by `pnpm run verify:no-comments`.

## Type Safety, Testing & Tooling

- Strict TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, `noImplicitOverride: true`, `noPropertyAccessFromIndexSignature: true`, `verbatimModuleSyntax: true`).
- Never use `any`; narrow `unknown` at I/O boundaries with Zod or explicit type guards.
- Follow React 19, Vite 8, CSS Modules (`*.module.css`), WCAG accessibility, and React Testing Library (`getByRole` / `userEvent`) best practices.
- Run `pnpm run check` before considering any change complete:
  1. `pnpm run verify:no-comments`
  2. `pnpm run lint:boundaries`
  3. `pnpm run lint`
  4. `pnpm run typecheck`
  5. `pnpm run build`
  6. `pnpm run build:playground`
  7. `pnpm run test`
