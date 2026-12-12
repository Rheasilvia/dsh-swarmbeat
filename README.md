# SwarmBeat

Independent multi-agent coordination plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`>=0.2.3-alpha.4 <0.3.0`).

## Structure

- `src/index.ts`, `src/tools.ts`, `src/commands.ts`: DSH Host Cordis plugin entry points (`dsh-swarmbeat`, `dsh-swarmbeat/tools`, `dsh-swarmbeat/commands`), delegating into `src/host/`.
- `src/client/index.ts`: DSH dynamic Web Client plugin entry point (`dsh-swarmbeat/client`), built directly into `lib/client.js` with `window.__ModuleLoader__.load` and compiled CSS Modules.
- `src/shared/`, `src/host/`, `src/client/`: Three-domain plugin layout (`shared` isomorphic leaf, `host` Node engines and adapters, `client` six-layer React UI) wired via `@` path aliases (`tsconfig.json` + bundled `lib/types/**/*.d.ts`) and guarded by `dependency-cruiser`.
- `assets/icon.svg`: Comment-free DSH bundle icon.
- `tests/`: Consolidated test suites (`shared/`, `host/`, `client/`, `playground/`, `integration/`) and shared scenario fixtures (`tests/fixtures/`).
- `playground/`: Standalone Vite 8 + React 19 preview application for inspecting UI views locally.
- `scripts/verify-no-comments.ts`: AST-based mechanical zero-comment gate.

## Commands

```sh
pnpm install
pnpm run check
pnpm run dev:playground
pnpm run test:coverage
pnpm run dev:watch
pnpm run dev:dsh:link
pnpm run dev:dsh:web
pnpm run test:pack-smoke
```

## Local Integration with DeepSeek Harness (`dsh web` / `dev:web`)

`dsh-swarmbeat` stays completely decoupled from `deepseek-harness` (no Git submodule, zero edits to the host repo) and isolates its dev profile and credentials under `.dsh-dev/` (`DSH_HOME`). See [ADR 0004](./docs/adr/0004-out-of-tree-dsh-dev-linking-and-pack-smoke.md).

### 1. Link into an isolated `web` profile

Default mode uses the published `@deepseek-ai/dsh` CLI (`0.2.3-alpha.4`, override via `DSH_CLI_VERSION`):

```sh
pnpm run dev:dsh:link
```

Or link against a built sibling `deepseek-harness` source checkout (run `pnpm install && pnpm run build:artifacts` in `deepseek-harness` first):

```sh
DSH_REPO_DIR=../deepseek-harness pnpm run dev:dsh:link
```

Put your real LLM API keys in `.dsh-dev/.env` (gitignored) or export them in your shell before starting the server.

### 2. Run live Web integration (`tsdown --watch` + `dsh web`)

- **Terminal 1** (rebuild plugin bundles on edit; browser UI changes trigger DSH Client stat-poll reload automatically, while Host bundle edits take effect after restarting Terminal 2):

```sh
pnpm run dev:watch
```

- **Terminal 2** (launch isolated `dsh web`, default `--no-open`; pass `--open` to open a browser):

```sh
pnpm run dev:dsh:web
```

- If co-developing `deepseek-harness` frontend/host code simultaneously via `dev:web`:

```sh
DSH_REPO_DIR=../deepseek-harness pnpm run dev:dsh:web -- --dev-web
```

## Tarball Smoke Check & Profile Installation

Verify `pnpm pack` contents, exports, and bundle composition in a disposable temp `DSH_HOME`:

```sh
pnpm run test:pack-smoke
```

Install the prebuilt local archive into an isolated Web profile from this checkout:

```sh
pnpm run build
pnpm pack
DSH_HOME="$PWD/.dsh-dev" dsh plugin --profile web add "$PWD/dsh-swarmbeat-0.1.0.tgz"
```
