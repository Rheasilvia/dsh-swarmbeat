# ADR 0001: Single DSH Bundle Packaging, Deep Modules, and Zero-Comment Policy

- **Status**: Partially superseded by ADR-0012 (Decision 2 replaced by DSH three-domain layout under `src/{shared,host,client}/`)
- **Date**: 2026-12-10

## Context

`dsh-agy-swarm` implements Antigravity Native Swarm orchestration (`board`, `wake`, `workspace`, `swarm`, model tools, `/swarm` command, and Web Session panel UI) as an external plugin for DeepSeek Harness (`>=0.2.3-alpha.4 <0.3.0`).

We need an architecture that installs cleanly into DSH via `dsh plugin add`, keeps browser and Node code strictly isolated, prevents cross-module internal coupling, and enforces a strict zero-comment codebase invariant.

## Decisions

1. **Single Root DSH Bundle Package**:
   - Publish one root package `dsh-agy-swarm` declaring `dsh.bundle.patch: "./cordis.patch.yml"` and `dsh.client.platform: "web"`.
   - Expose subpath Host plugins (`dsh-agy-swarm`, `dsh-agy-swarm/tools`, `dsh-agy-swarm/commands`) and the DSH dynamic Web Client bundle (`dsh-agy-swarm/client` built into `lib/client.js` using `window.__ModuleLoader__.load` and compiled CSS Modules via `lightningcss`).
2. **Flat Deep Modules under `src/packages/`**:
   - Organize domain logic into flat packages under `src/packages/{protocol,board,wake,workspace,swarm,host,client}/`.
   - Enforce entry-point boundaries, test isolation, cycle freedom, and Node/Client layering via `.dependency-cruiser.cjs` (`pnpm run lint:boundaries`).
3. **Standalone Vite 8 Preview Playground**:
   - Provide `playground/` backed by Vite 8 + React 19 so UI views can be developed, visually verified, and regression-tested independently of a live DSH host.
4. **Mechanical Zero-Comment Enforcement**:
   - Prohibit all code comments (`//`, `/* */`, `/** */`, CSS comments, HTML/SVG comments) across source, tests, scripts, playground, and config files, verified mechanically via `scripts/verify-no-comments.ts`.

## Consequences

- Every capability slice stays localized inside one deep module with minimal root entry points.
- `dsh-agy-swarm` can be linked directly into a DSH profile with `dsh plugin --profile <name> add /path/to/dsh-agy-swarm` or packaged via `pnpm pack`.
- All contributors and agents must express intent through explicit types, small well-named functions, and domain glossary identifiers instead of inline comments.
