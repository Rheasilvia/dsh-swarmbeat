# ADR 0012: DSH Three-Domain Layout, `@` Path Aliases, Feature-First Client, and Explicit Guardrails

- **Status**: Accepted
- **Date**: 2026-12-11
- **Deciders**: `dsh-agy-swarm` maintainers
- **Supersedes**: ADR-0001 Decision 2 (`Flat Deep Modules under src/packages/`)
- **Amends**: ADR-0009, ADR-0010, ADR-0011

## Context

Six structural problems remained after ADR-0008 through ADR-0011.

1. Seven packages repeated the `src/packages/<name>/lib/` nesting. DSH plugins such as `dsh-experimental-liveshare` and `dsh-deepseek-chat-import` organize `src/` by runtime. Our root also had an extra `src/client.ts` forwarding module.
2. ADR-0011 separated the orchestrator and DSH adapter into collaborators, but files still sat in flat directories. Seven names started with `orchestrator-`, five with `scripted-`, six with `dsh-`, eight with `board-`, and three with `wake-`.
3. `ScriptedSwarmAdapter` and four scenarios, `SwarmPlaygroundWorkbench`, playground locales and preferences, shared fixtures, and a 126-line `client/testing.ts` barrel expanded the production tree and declarations. They required special isolation rules. The board and wake descriptors, `swarm/manifest.ts`, and the nine-line `workspace/modes.ts` had no production callers.
4. Only `board/` and `graph/` had feature directories under `client/lib/views/`. Seven groups of views remained at the top level. `state/` mixed pure state machines with React hooks in `useBoardSync.ts` and `ui-preferences-store.ts`.
5. `icon.svg` sat at the repository root. The `./icon` export duplicated the package's `icon` field.
6. The package used `#` subpath imports. The client team preferred `@shared`, `@host/*`, `@client/*`, and `@fixtures/*`, but switching directly to TypeScript paths would leave unresolved aliases in published declarations.

Keep decisions 1, 3, and 4 from ADR-0001 covering a single root bundle, a standalone Vite 8 playground, and mechanical enforcement of the zero-comment rule.

## Decisions

### 1. Organize production code by runtime

Reserve `src/` for production. Keep `src/index.ts`, `src/tools.ts`, and `src/commands.ts` thin and retain `src/css-modules.d.ts`. Remove the intermediate `src/packages/` and per-package `lib/` directories.

- `src/shared/` contains portable leaf modules for protocol types, constants, role policy, member lifecycle, mention parsing, prompt construction, and Zod wire schemas. Keep Node and React dependencies out.
- `src/host/` contains the Node runtime and plugin. Group collaborators in `board/`, `wake/`, `workspace/`, `swarm/` with `orchestrator/`, `adapter/` with Cordis strategies, composers, catalogs, and registries, and `plugins/` with tool and command definitions. Keep `service.ts`, `http-api.ts`, `projection.ts`, `config.ts`, `index.ts`, `tools.ts`, and `commands.ts` at the host boundary. Drop redundant filename prefixes.
- `src/client/` contains the browser plugin. Remove `src/client.ts` and build `lib/client.js` directly from `src/client/index.ts` with `tsdown`. Point `package.json#exports["./client"].types` at `./lib/types/client/index.d.ts`.

Export only `inject` and `apply` from the Cordis client entry point. Keep `src/client/{sync,prefs,ui}.ts` available to tests and the playground, outside the package exports.

### 2. Consolidate assets and clean up the DSH manifest

Move the icon to `assets/icon.svg`. Update `icon`, `files`, `./tools/icon`, and `./commands/icon` in `package.json`. Remove the redundant `./icon` export. The root field and subplugin `<specifier>/icon` entries follow the contract in `@deepseek-ai/dsh-package-manifest`.

### 3. Separate six client layers and isolate the playground

Each layer may depend on earlier layers in the following order.

1. `domain/` contains pure domain logic and `locales/{index,en,zh}.ts`.
2. `state/` contains React-free `board-sync/` and `preferences/` stores.
3. `hooks/` contains `useBoardSync.ts` and `useUiPreferences.ts`.
4. `components/` contains shared view primitives and `tokens.module.css`.
5. `features/` groups `board/`, `graph/`, `chat/`, and `session/`.
6. `dsh/` registers slots, activity sources, and command rules.

Move `SwarmPlaygroundWorkbench`, its styles, `playground-locales`, and `playground-preferences` to `playground/src/`. Delete `src/client/preview.tsx`. The playground assembles the client through `@client/{ui,prefs,sync}` without exceptions to the dependency rules.

### 4. Separate tests and fixtures from production

- Move tests to `tests/shared/`, `tests/host/`, `tests/client/`, and `tests/integration/`. Keep client unit tests, helpers, component tests, and accessibility checks under `tests/client/`.
- Move `ScriptedSwarmAdapter` and its four scenarios to `tests/host/swarm/scripted/`. Share the four independent scenario fixtures through `@fixtures/swarm-scenarios` from `tests/fixtures/swarm-scenarios/` so the playground and client tests can both import them.
- Remove the `client/testing.ts` barrel. Component and integration tests use `@client/{sync,prefs,ui}`. Put pure algorithm and state-machine tests under `tests/client/unit/`, explicitly allowed to import `@client/domain/*` and `@client/state/*`.
- Delete `board/descriptor.ts`, `wake/descriptor.ts`, `swarm/manifest.ts`, and their test-only exports. Inline `workspace/modes.ts` in `workspace/manager.ts`.

### 5. Resolve aliases and publish portable declarations

Replace `package.json#imports` with `tsconfig.json` paths for `@shared`, `@shared/prompts`, `@host`, `@host/{tools,commands,board,wake,workspace,swarm,adapter}`, `@client`, `@client/{sync,prefs,ui}`, `@client/{domain,state,hooks,components,features,dsh}/*`, and `@fixtures/*`.

Use the existing toolchain. Enable `resolve.tsconfigPaths: true` in Vite 8 and Vitest 4. Extend `createClientCssPlugin` in `tsdown.config.ts` to resolve `@client/*` CSS Modules. Have `build:types` bundle `lib/types/` using the `rolldown-plugin-dts` support in `tsdown` with `emitDtsOnly: true` and `sourcemap: true`. In `tests/integration/bundle.test.ts`, reject any unresolved `@shared`, `@host`, `@client`, or `@fixtures` alias in emitted `.d.ts` files.

### 6. Enforce explicit public entry points

Replace the old package-depth checks in `.dependency-cruiser.cjs` with explicit entry point allowlists.

- Cross-module, test, and playground imports use public entry points, with the unit-test exceptions above.
- Keep `shared/` a leaf and keep `node:*` out of both `shared/` and `client/`. Isolate host and client in both directions. Order host layers from `board` and `workspace` through `wake` and `swarm` to the adapter, service, HTTP API, and plugins.
- Enforce the six client layers and prohibit React in `domain/` and `state/`.
- Block playground imports from `src/client/index.ts`, `src/client/dsh/`, and `src/host/`.

In `.oxlintrc.json` cap `src/**/*.{ts,tsx}` at 400 lines per file and reject deep relative imports matching `../../*`.

## Considered options

1. Keeping `src/packages/*` would preserve the old package boundaries. The three runtime directories make the DSH execution environments visible directly in the source tree.
2. Keeping `./icon.svg` would match 27 official plugins. The manifest accepts a relative path inside the package with a file size of at most 256 KiB. Moving the file to `assets/` keeps the root uncluttered.
3. Node's native `#` subpath imports avoid a declaration bundling step. The chosen `@` paths follow client conventions, and bundling plus the artifact test protects consumers.

## Consequences

The production tree excludes tests, simulators, and playground code. Dependency checks, lint rules, and bundle tests enforce runtime isolation and portable declarations. The glossary now defines a deep module by its interface and responsibilities independently of its location.
