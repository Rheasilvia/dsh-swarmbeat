# 0026. Drop DSH 0.2 compatibility and target 0.3.0+ only

- **Status**: Accepted
- **Date**: 2026-12-17
- **Supersedes**: [ADR-0019](0019-semver-compatibility-range-and-anchor-host-matrix.md)
- **Amends**: [ADR-0020](0020-host-deep-seams-and-single-authorities.md), [ADR-0025](0025-css-modules-bundle-and-ci-optimization.md)
- **Related**: [ADR-0016](0016-release-distribution-and-market-compatibility.md)

## Context

SwarmBeat previously maintained compatibility with DeepSeek Harness `0.2.2-rc.5` alongside `^0.3.0-rc.1` ([ADR-0019](0019-semver-compatibility-range-and-anchor-host-matrix.md)). Carrying both generations imposed ongoing maintenance cost:

1. Host adapters in [src/host/dsh-compat.ts](../../src/host/dsh-compat.ts) had to dynamically probe `@deepseek-ai/dsh-session-store`, fall back to `@deepseek-ai/dsh-session` or local `0.2.2-rc.5` fork validation re-implementations, and keep `@deepseek-ai/dsh-session-store` optional.
2. Client slot registration in [src/client/dsh/register-activity-source.ts](../../src/client/dsh/slots/register-activity-source.ts) and [src/client/dsh/mount.ts](../../src/client/dsh/apply-client-plugin.ts) kept deprecated `sessionActivities`, `conversation.session.panel.section` / `section.actions` / `subagent.footer` slots, and manual `<style>` injection for `0.2.2-rc.5` alongside `0.3.x` `sessionPanelActivities` and `__ModuleLoader__` CSS tracking.
3. Development dependencies remained pinned at `0.2.3-alpha.4`, CI ([candidate.yml](../../.github/workflows/candidate.yml)) duplicated cross-platform builds and runs across both `0.2.2-rc.5` and `0.3.0-rc.3`, and the Harbor evaluation suite (`tests/integration/harbor/`) separately retained Linux/Docker fixtures and a lockfile for `0.2.2-rc.5` alongside `0.3.0-rc.1` and `0.3.0-rc.2`.

## Decisions

1. **Narrow Declared Compatibility Range to `^0.3.0-rc.1`**:
   - Set `engines.dsh` and all `@deepseek-ai/dsh-*` `peerDependencies` to `^0.3.0-rc.1`, `@deepseek-ai/cordis` to `^4.2.0`, and `@deepseek-ai/schemastery` to `^3.20.0`.
   - Remove `peerDependenciesMeta`, making `@deepseek-ai/dsh-session-store` required on all supported hosts.
   - Upgrade all DSH `devDependencies` to `0.3.0-rc.3` (with `@deepseek-ai/cordis` `4.2.1` and `@deepseek-ai/schemastery` `3.20.1`). Because `0.3.0-rc.3` is the latest published DSH release on npm and `node-semver` excludes prereleases from `^0.3.0`, `^0.3.0-rc.1` admits `0.3.0-rc.1`+ and `0.3.x` releases while still blocking `<0.3.0-rc.1` and `>=0.4.0-0`.
   - Keep the `0.3.0-rc.3` entries under `minimumReleaseAgeExclude` in [pnpm-workspace.yaml](../../pnpm-workspace.yaml) temporarily until 24 hours after `0.3.0-rc.3`'s npm publish (`2026-12-16T08:47:19Z`), and remove them after `2026-12-17T08:47Z`.
2. **Delete `0.2.x` runtime shims**:
   - Remove fallback session-log/surface validation, dynamic `createRequire('@deepseek-ai/dsh-session-store')`, `DshSessionCompatProbe`, `registerLegacyStyles`, `sessionActivities`, and the `0.2`-only session panel/footer slots in [src/host/dsh-compat.ts](../../src/host/dsh-compat.ts), [src/client/dsh/mount.ts](../../src/client/dsh/apply-client-plugin.ts), and [src/client/dsh/register-activity-source.ts](../../src/client/dsh/slots/register-activity-source.ts). Keep `SwarmSessionSection` in `@client/ui` for Playground while dropping it from the built `lib/client.js` bundle.
   - Remove the remaining `0.2` adapter fallbacks in [src/host/adapter/agent-composer.ts](../../src/host/adapter/agent-composer.ts) (the `tools.restrict` `definitions` / `unknown global tool` catch fallback, since `0.3.x` `tools.restrict({ deny })` accepts any name before registration) and in [src/host/adapter/turn-hooks.ts](../../src/host/adapter/turn-hooks.ts) (the `message.source.kind === 'user'` branch in `isSubagentActivationMessage`, since `0.3.x` `startActivation` emits `agent-message` / `relay`).
3. **Single `0.3.x` Anchor Host Matrix with Lower and Upper Negative Guards**:
   - Pin [candidate.yml](../../.github/workflows/candidate.yml) and [scripts/release.ts](../../scripts/release.ts) to the single `rc3` anchor (`0.3.0-rc.3`), halving candidate verification to 6 cross-platform GUI runs (Web + Electron Desktop across Linux, macOS, Windows) and 6 Linux non-GUI profile checks (including `sdk-preset`), removing the Linux `0.2.2-rc.5` `mac-x64` desktop workaround.
   - Validate both boundary rejections (`0.2.2-rc.5` below and `0.4.0-rc.1` above) in `tests/integration/dsh-compatibility.ts`.
   - Remove `0.2.2-rc.5` from the Harbor evaluation schema, lockfiles, and fixtures (`tests/integration/harbor/`), keeping `0.3.0-rc.1` and `0.3.0-rc.2` until Harbor experiments are re-baselined.

### Conflicts & Amendments

- _Supersedes [ADR-0019](0019-semver-compatibility-range-and-anchor-host-matrix.md) (dual-anchor `0.2.2-rc.5 || ^0.3.0-rc.1` policy)_: replaced by `^0.3.0-rc.1` and the single `0.3.0-rc.3` (`rc3`) anchor.
- _Amends [ADR-0020](0020-host-deep-seams-and-single-authorities.md) (Decision 1 & Decision 2)_: removes `DshSessionCompatProbe` / `sessionCompatProbe` injection on `DshAgentAdapterOptions` and dynamic `createRequire('@deepseek-ai/dsh-session-store')` / `0.2.2-rc.5` fallback validation from [src/host/dsh-compat.ts](../../src/host/dsh-compat.ts); [src/host/projection.ts](../../src/host/projection.ts) now imports `appendPluginRecord` and `pluginRecordOf` directly from `@deepseek-ai/dsh-session-store`, while [src/host/dsh-compat.ts](../../src/host/dsh-compat.ts) retains typed optional Cordis lookups and direct `dsh-session` / `dsh-session-store` wrappers.
- _Amends [ADR-0025](0025-css-modules-bundle-and-ci-optimization.md) (Decision 3, Decision 5 & Consequences)_: removes `registerLegacyStyles` and the `swarmbeatMetadata` linkage in favor of inlining `meta:()=>({stylesheets:${STYLE_MARKER}})` directly in [tsdown.config.ts](../../tsdown.config.ts) (dropping the `swarmbeatMetadata` assertion from [tests/integration/bundle.test.ts](../../tests/integration/bundle.test.ts)), removes the `../rc` cache from [check.yml](../../.github/workflows/check.yml) (keeping only `../rc3`), and narrows [candidate.yml](../../.github/workflows/candidate.yml) from 12 GUI / 11 profile checks to 6 GUI / 6 profile checks.

## Consequences

- Supersedes [ADR-0019](0019-semver-compatibility-range-and-anchor-host-matrix.md)'s dual-anchor `0.2.2-rc.5 || ^0.3.0-rc.1` policy and amends [ADR-0020](0020-host-deep-seams-and-single-authorities.md) and [ADR-0025](0025-css-modules-bundle-and-ci-optimization.md).
- DSH `0.2.x` hosts are explicitly rejected at install/boot (`engines.dsh: ^0.3.0-rc.1`).
- Production bundles shrink further (no legacy style injector, legacy activity slots, or fallback session validator), and CI skips cloning, building, and caching `deepseek-harness` `0.2.2-rc.5`.
