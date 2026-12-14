# 0016. Stable releases, dependency boundaries, and dsh-market compatibility

- **Status**: Accepted (exact-enumeration rule superseded by [ADR-0019](0019-semver-compatibility-range-and-anchor-host-matrix.md))
- **Date**: 2026-12-12

## Context

Version `v0.1.0` shipped as an offline `.tgz` attached to a GitHub prerelease. It was absent from npm and the community market `dsh-market`, which uses the `awesome-dsh-plugin` catalog. Preparing for distribution exposed three constraints.

1. The market checks both `engines.dsh` and the version ranges of host-coupled `@deepseek-ai/dsh*` packages in `dependencies`. The unused `@deepseek-ai/dsh-brand: 0.2.3-alpha.4` entry in `0.1.0` blocked installation on other verified hosts. The package also pinned an old alpha of `@deepseek-ai/schemastery`. The catalog recommends declaring host packages as peers.
2. For a prerelease to match, node-semver requires a comparator with the same `major.minor.patch` tuple and a prerelease tag in the matching range. Upstream had published `0.3.0-rc.1` under the npm `next` tag.
3. The market prefers npm for installation and updates. The native DSH discovery index includes only packages published to npm. GitHub's `/releases/latest` points to a stable release, and configuring npm trusted publishing requires an existing package.

## Decisions

- Preserve the historical `v0.1.0` tag. Release the corrected dependency boundary and compatibility matrix as `0.1.1`, the first stable version.
- Reject host-coupled `@deepseek-ai/dsh*` entries in `dependencies` during release checks. Remove `@deepseek-ai/dsh-brand`. Move `@deepseek-ai/schemastery` to `peerDependencies` with the range `^3.19.0 || ^3.20.0-alpha.3` and verify all non-GUI profiles.
- Enumerate `0.2.2-rc.5 || 0.3.0-rc.1` in `engines.dsh` and the corresponding host peer ranges. The optional `dsh-session-store` peer targets `0.3.0-rc.1`. Require six CI jobs across two hosts and three platforms, covering 12 client checks and 11 non-GUI profile checks. Use `0.3.0-rc.2` to verify that unsupported versions are rejected. (Superseded for `engines.dsh` ranges and anchor host selection by [ADR-0019](0019-semver-compatibility-range-and-anchor-host-matrix.md).)
- Publish the first npm package manually with `--tag prerelease` to reserve the name. Configure trusted publishing through OIDC and approval through the `release` environment. The workflow publishes with `--provenance`, using `NPM_TOKEN` when present and switching to OIDC when removed. Publish the same `.tgz` archive and its `.sha256` digest on a stable GitHub Release. Submit one YAML entry in the `workflow` category to `awesome-dsh-plugin` with a square bitmap icon hosted on GitHub. Omit `tarball:` so `probe-npm` can resolve the release.
- Use one dark SVG banner with rounded corners in both guides. This avoids theme mismatches on GitHub, invisible artwork on npm's white background, and rendering differences in the market. Retain the transparent light and dark wordmarks for the playground.

## Considered options

- A GitHub-only archive at `/releases/latest/download/dsh-swarmbeat.tgz` would permit market updates but lose npm download counts for the previous 30 days and exclude the plugin from native discovery.
- Retaining `0.2.3-alpha.4` and `0.3.0-alpha.1` would double the matrix to 12 jobs and 24 client checks. Neither alpha was a stable-release target. Align the declared versions with the release checks.
- GitHub-specific `#gh-light-mode-only` and `#gh-dark-mode-only` anchors avoid some `<picture>` issues, but other renderers can show both images. A single banner works across hosts.

## Consequences

Add future DSH versions explicitly with `||` and cover them in the cross-platform matrix and rejection checks. Keep historical `.scratch/` artifacts off `main`, retain `.gitkeep`, and make release tests independent of scratch evidence.

The initial release requires a maintainer to reserve the npm name, bind the trusted publisher, approve the release environment, and submit the catalog pull request.
