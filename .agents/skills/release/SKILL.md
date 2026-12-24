---
name: release
description: Rehearse a SwarmBeat release locally, inspect a packed candidate and verify the matching DSH matrix and source evidence before distribution.
---

# SwarmBeat release rehearsal

Use a clean, trusted Git checkout with full history, Linux x64, Git, tar, Node 24.24.0 and pnpm 12.29.0. Prepare the isolated [Web and Electron installations](../dsh-integration-test/SKILL.md) for each tag. Use only temporary homes and scripted models. Stop on failed commands. Never sign in, read personal credentials, edit daily profiles, rewrite history, change remotes, tag, push, publish or submit listings.

Prepare and integrate same-version changes (including the version bump) on a `release/<version>` branch (without a leading `v`; see [branch naming](../../../CONTRIBUTING.md#branch-naming)) before merging into `main`.

## Freeze one candidate

Run from the repository root. Set `DSH_REPO_DIR` to the built `0.3.0-rc.5` host. The pack smoke accepts the chosen archive directly. Without an argument it builds a separate temporary archive.

```sh
set -eu
test -z "$(git status --porcelain)"
REVISION=$(git rev-parse HEAD)
results=$(mktemp -d)
pnpm install --frozen-lockfile --ignore-scripts
pnpm run check
pnpm pack --ignore-scripts --pack-destination "$results"
ARCHIVE=$(find "$results" -name '*.tgz')
node scripts/release.ts "$ARCHIVE" --inventory > "$results/inventory.json"
DSH_REPO_DIR="$DSH_REPO_DIR" pnpm run test:pack-smoke "$ARCHIVE"
```

Inspect the revision, version, lockfile and archive SHA-256 and exact file list. The inventory compares package bytes against this build, allowing pnpm to omit the prepare script. Confirm exported entrypoints, declarations, locales, details, patch and icon via the installed package. Rebuild and repeat all checks after a content change. Keep the original archive outside Git.

## Collect evidence

Set `key` to `rc3`, `CLI` to the `0.3.0-rc.5` executable, and `DSH_SOURCE` to its built checkout. Use the same results directory.

```sh
pnpm run test:web "$CLI" "$ARCHIVE" "$results/web-$key" "$REVISION"
pnpm run test:desktop "$DSH_SOURCE" "$ARCHIVE" "$results/desktop-$key" "$REVISION"
pnpm exec tsx tests/integration/dsh-profiles.ts "$CLI" "$ARCHIVE" > "$results/profiles-$key.jsonl"
```

Set `RC3_MODULES` to the isolated `0.3.0-rc.5` CLI dependency directory containing `@deepseek-ai/dsh-app-boot`. Set `DSH_BIN` to the `0.3.0-rc.5` CLI and `PNPM11_BIN` to the directory containing pnpm 11.28.5. Keep [source tests](../../../docs/agents/install-sources.md) on the same clean commit. The local registry and HTTP tests serve the archive. Git and directory tests use source.

```sh
export DSH_BIN DSH_REPO_DIR
pnpm exec tsx tests/integration/dsh-compatibility.ts "$ARCHIVE" 0.2.2-rc.5,0.4.0-rc.1 "$RC3_MODULES" > "$results/compatibility.json"
node scripts/test-install-sources.ts "$ARCHIVE" > "$results/sources-12.log"
PATH="$PNPM11_BIN:$PATH" node scripts/test-install-sources.ts "$ARCHIVE" > "$results/sources-11.log"
test -z "$(git status --porcelain)"
node scripts/release.ts "$ARCHIVE" "$results"
```

Require a zero exit and `local dry run`. Check the two Linux GUI reports (`rc3` Web and Desktop), 6 non-GUI profile rows (including `sdk-preset`), compatibility (`engines.dsh: ^0.3.0-rc.1`, rejecting `0.2.2-rc.5` and `0.4.0-rc.1`) and 12 source results against both README tables. Check the negative path with `node scripts/release.ts "$ARCHIVE" "$(mktemp -d)"` in a separate shell. Expect exit 1, `BLOCKED` and missing filenames. For a mismatch, preserve the first diagnostic, identify the host and digest, and rerun the affected setup in a fresh directory. Keep failed attempts separate.

## Cross-platform release check and approval-gated release

The local Linux rehearsal above covers two GUI runs. For a public candidate, also collect the same Web and Desktop reports on macOS and Windows using the frozen archive. Add the directories `macos/{web,desktop}-rc3` and `windows/{web,desktop}-rc3` under the results directory. Run `node scripts/release.ts "$ARCHIVE" "$results" --cross-platform` to require all 6 GUI reports (2 Linux + 2 macOS + 2 Windows). Linux keeps the original report paths and the 6 profile rows, 12 source results and `0.2.2-rc.5` / `0.4.0-rc.1` negative compatibility checks.

Keep candidate verification strictly separated from distribution privileges:

- **Read-only candidate verification** ([candidate.yml](../../../.github/workflows/candidate.yml)): supports both manual `workflow_dispatch` and reusable `workflow_call` with `permissions: contents: read` only. It freezes one `.tgz`, exposes `version`, `archive` and `sha256` outputs, runs the 1-anchor × 3-OS (6 GUI) + 6 Linux non-GUI + 12 source + `0.2.2-rc.5`/`0.4.0-rc.1` compatibility matrix on isolated runners, and verifies everything with `--cross-platform`. Its `candidate` artifact holds the exact bytes to inspect; it can never tag, create releases or publish packages.
- **Approval-gated official release** ([release.yml](../../../.github/workflows/release.yml)): manual `workflow_dispatch` with a required `version` input. Its read-only `preflight` job verifies stable semver format, `package.json` match and absence of existing Git tag, GitHub Release and npm version; its `candidate` job reuses `./.github/workflows/candidate.yml` with `contents: read`; only after the full matrix passes does the `publish` job wait for human approval in the protected `release` deployment environment with scoped `id-token: write` and `contents: write` permissions. After approval, it ensures npm `>= 11.5.1`, verifies the downloaded `candidate` archive filename and SHA-256 against the verified outputs, publishes that exact frozen `.tgz` (`--access public --provenance`) using the `release` environment's `NPM_TOKEN` secret when present or npm OIDC Trusted Publishing when unset, creates the official non-prerelease `--latest` GitHub Release attaching the same `.tgz` and `.sha256`, and triggers best-effort `npmmirror` sync.

## Review before distribution

- Inspect `git ls-files .scratch .agents` and `git rev-list --objects --all`. Check all reachable blobs, commit messages and author metadata locally for credentials, contact information and absolute links. Inspect screenshots, image metadata, packed source maps, dependency licenses, original artwork and attribution. Report locations and counts without printing sensitive values. Escalate unresolved findings to the maintainer.
- Review [protocol](../swarm-protocol/SKILL.md), [UI](../swarm-ui/SKILL.md), [compatibility](../dsh-compatibility/SKILL.md), [integration](../dsh-integration-test/SKILL.md) and [documentation](../project-docs/SKILL.md) evidence. Keep optional services and the older Desktop Linux workaround explicit. A local run cannot qualify official installers.
- Record the inventory, commands, OS, runtime versions, sanitized reports, failures, blocked checks, omissions and justified exclusions on the local ticket. Missing required evidence or unresolved publication risks block distribution. Repository ownership, package ownership, live downloads and catalog discovery need separate authorization and verification.
