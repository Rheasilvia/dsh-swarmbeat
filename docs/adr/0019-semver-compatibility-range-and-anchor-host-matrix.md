# 0019. Semver compatibility range and anchor host matrix

- **Status**: Superseded by [ADR-0026](0026-drop-dsh-0-2-compatibility.md) (`0.2.2-rc.5` dropped; single `0.3.0-rc.3` anchor retained)
- **Date**: 2026-12-14
- **Related**: [ADR-0016](0016-release-distribution-and-market-compatibility.md)

## Context

Under [ADR-0016](0016-release-distribution-and-market-compatibility.md), `package.json` enumerated every supported DeepSeek Harness (DSH) release explicitly with `||` (`0.2.2-rc.5 || 0.3.0-rc.1`), and CI, release scripts, and documentation tests treated `engines.dsh.split(' || ')` as the exact test matrix.

DSH Desktop auto-updates across `0.3.0-rc.x` prereleases (for example, `0.3.0-rc.1` to `0.3.0-rc.2`). Exact enumeration has two scaling problems: every compatible patch/RC host bump blocks existing SwarmBeat installs until a new plugin archive is shipped, and adding each RC to the matrix grows cross-platform CI runs linearly (`+6` GUI runs per host).

## Decisions

1. **Decouple Declared Compatibility Range from Verified Host Matrix**:
   - Declare `0.2.2-rc.5 || ^0.3.0-rc.1` in `engines.dsh` and core `@deepseek-ai/dsh-*` `peerDependencies`, and `^0.3.0-rc.1` for the optional `@deepseek-ai/dsh-session-store` peer (introduced in `0.3.x`). Because DSH evaluates `engines.dsh` with `includePrerelease: true` and `node-semver` stops `^0.3.0-rc.1` strictly below `0.4.0-0`, this admits `0.2.2-rc.5` and all `0.3.x` releases from `0.3.0-rc.1` onward while rejecting older `0.3.0-alpha.1` and future `0.4.0-*` hosts.
   - Keep the **Verified Host Matrix** in [candidate.yml](../../.github/workflows/candidate.yml) at two boundary anchors: the legacy `0.2.2-rc.5` baseline (`rc`) and the latest `0.3.x` anchor (`rc3`, currently `0.3.0-rc.3`), maintaining 6 CI jobs / 12 cross-platform GUI runs and 11 Linux non-GUI profile checks.
2. **Guard the upper boundary negatively**: Test `dsh-compatibility.ts` against `0.4.0-rc.1` (instead of the next `0.3.0-rc.x`) to confirm that `0.4.0-*` prereleases are rejected even under DSH's `includePrerelease: true` evaluator.
3. **Single source of truth for the Verified Host Matrix**: Read the anchor host versions from [candidate.yml](../../.github/workflows/candidate.yml) in [release.yml](../../.github/workflows/release.yml), [docs.test.ts](../../tests/integration/docs.test.ts), and [workflows.test.ts](../../tests/integration/workflows.test.ts) rather than splitting `engines.dsh`. Require `README.md` and `README.zh.md` to publish both the declared range and the verified anchor table.

## Considered options

- **Enumerate every RC explicitly**: Rejected because DSH Desktop auto-updates break installed plugins on every `0.3.0-rc.x` bump and add redundant CI runs across patch-equivalent release candidates.
- **Tighten to `>=0.3.0-rc.1 <0.3.1-0`**: Rejected because compatible `0.3.1+` minor fixes inside the `0.3.x` line would again be blocked without an urgent plugin release, while breaking DSH host changes belong in `0.4.0`+.
- **Drop `0.2.2-rc.5` and declare only `^0.3.0-rc.1`**: Rejected for now while users remain on `0.2.2-rc.5` and no breaking change prevents sharing one bundle.

## Consequences

- Partially supersedes [ADR-0016](0016-release-distribution-and-market-compatibility.md)'s exact-enumeration and `0.3.0-rc.2` negative-check rules while retaining all dependency-boundary, npm provenance, and banner decisions.
- Under default pnpm peer resolution (`includePrerelease: false`), a future `0.3.1-rc.1` prerelease may emit a non-blocking peer warning while still passing DSH's own `engines.dsh` compatibility check; final `0.3.0` and `0.3.1` releases match both checks cleanly.
- When DSH releases a newer `0.3.x` host, maintainers advance only the `rc3` anchor in [candidate.yml](../../.github/workflows/candidate.yml), [scripts/release.ts](../../scripts/release.ts), and the README/docs matrices without breaking existing users.
