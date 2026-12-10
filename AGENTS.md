# AGENTS.md

`dsh-agy-swarm` is a TypeScript DeepSeek Harness plugin bundle implementing Antigravity Native Swarm orchestration.

## Agent skills

### Issue tracker

Local markdown files in `.scratch/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five canonical triage roles (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context (`GLOSSARY.md` + `docs/adr/` at the repo root). See `docs/agents/domain.md`.

## Architecture & Module Boundaries

- Packages are deep modules: see [src/packages/README.md](./src/packages/README.md) before adding or importing one.
- Use `package.json` subpath imports (`#protocol`, `#protocol/prompts`, `#board`, `#wake`, `#workspace`, `#swarm`, `#host`, `#client/{domain,state,primitives,views,dsh,playground}/*`, `#client/{prefs,preview,sync,testing}`) for cross-package and cross-layer imports; deep relative paths (`../../*`) are forbidden by `oxlint`.
- Top-level DSH bundle entry points in `src/` (`index.ts`, `tools.ts`, `commands.ts`, `client.ts`) are thin public delegations into `src/packages/host/` and `src/packages/client/`.
- Client plugin export discipline: `src/packages/client/index.ts` and `src/client.ts` export only what Cordis dynamic loading requires (`inject`, `apply`). Internal components, stores, and helpers stay in `src/packages/client/lib/`; browser components never import `ctx` directly and receive data via props.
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
