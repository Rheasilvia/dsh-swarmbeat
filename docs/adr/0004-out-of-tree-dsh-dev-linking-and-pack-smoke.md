# ADR 0004: Out-of-Tree DeepSeek Harness Dev Linking and Tarball Smoke Testing

- **Status**: Accepted
- **Date**: 2026-12-10

## Context

`dsh-agy-swarm` is developed as an out-of-tree DeepSeek Harness bundle (`engines.dsh: ">=0.2.3-alpha.4 <0.3.0"`). During local Web integration we need live runtime verification against real DSH host services, SSE streams, and Web Client slots without coupling the plugin and `deepseek-harness` repositories via Git submodules, mutating `deepseek-harness`, or polluting the user's daily `~/.dsh/profiles/web`.

## Decisions

1. **No Git Submodule Coupling**: Keep `dsh-agy-swarm` and `deepseek-harness` as independent sibling repositories. Never mount either repository inside the other via `.gitmodules`, and never use bare `--patch` overlays as the primary integration path (because bare `--patch` skips bundle dependency and `dsh.client` roster resolution).
2. **Isolated `.dsh-dev/` Host Home**: Store development profiles, runtime state, and local LLM credentials (`.dsh-dev/.env` or shell environment variables) in root `.dsh-dev/` (overridable via `DSH_HOME`), excluded from Git, Prettier, Oxlint, and `verify:no-comments`.
3. **Dual-Mode Host Runner (`scripts/dsh-dev.ts`)**:
   - **Default npm CLI mode**: Run `@deepseek-ai/dsh@0.2.3-alpha.4` via `pnpm dlx` (`DSH_CLI_VERSION` override) so plugin development requires zero local DSH checkout builds.
   - **Optional source checkout mode (`DSH_REPO_DIR`)**: Point to a built sibling `deepseek-harness` checkout (`pnpm dsh`, or `pnpm run dev:web -- --skip-build --no-open` when `--dev-web` is passed) while leaving `deepseek-harness` working files untouched.
4. **Live Reload & Standalone Tarball Smoke Gate (`test:pack-smoke`)**: Pair `pnpm run dev:watch` (`tsdown --watch`, which triggers DSH Client stat-poll hot reload automatically on `lib/client.js` rebuilds; Host bundle changes restart `dev:dsh:web`) with an on-demand `pnpm run test:pack-smoke` script that packs a real `.tgz` into a temporary `DSH_HOME`, installs it via `dsh plugin --profile web add`, and verifies `dsh web --dump-config`.
5. **Self-Contained `prepare` Script (`scripts/prepare.ts`)**: Guard `husky` execution behind `.git` presence so external/tarball source prepares never fail outside a Git checkout.

## Consequences

- `deepseek-harness` remains completely unmodified during both daily development and source-mode co-debugging.
- Live Web integration tests real Cordis + `dsh.client` loading against real LLM APIs without risking `~/.dsh` profiles or leaking dev credentials into Git.
- Pre-publish packaging defects (`files`, `exports`, `dsh.bundle`, peer ranges) are caught deterministically by `pnpm run test:pack-smoke` without requiring network access inside `pnpm run check`.
