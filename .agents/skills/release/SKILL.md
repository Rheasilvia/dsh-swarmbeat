---
name: release
description: Rehearse a SwarmBeat release locally, inspect a packed candidate and verify the matching DSH matrix and source evidence before distribution.
---

# SwarmBeat release rehearsal

Use a clean, trusted Git checkout with full history, Linux x64, Git, tar, Node 24.24.0 and pnpm 12.29.0. Prepare the isolated [Web and Electron installations](../dsh-integration-test/SKILL.md) for each tag. Use only temporary homes and scripted models. Stop on failed commands. Never sign in, read personal credentials, edit daily profiles, rewrite history, change remotes, tag, push, publish or submit listings.

Prepare and integrate same-version changes (including the version bump) on a `release/<version>` branch (without a leading `v`; see [branch naming](../../../CONTRIBUTING.md#branch-naming)) before merging into `main`.

## Freeze one candidate

Run from the repository root. Set `DSH_RC3_REPO_DIR` (`0.3.0-rc.5` @ `42235f1263a2`) and `DSH_RC4_REPO_DIR` (`0.4.0-rc.1` @ `a27af8b2726e`) to the two built anchor hosts. The pack smoke accepts the chosen archive directly. Without an argument it builds a separate temporary archive.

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
DSH_REPO_DIR="$DSH_RC3_REPO_DIR" pnpm run test:pack-smoke "$ARCHIVE"
DSH_REPO_DIR="$DSH_RC4_REPO_DIR" pnpm run test:pack-smoke "$ARCHIVE"
```

Inspect the revision, version, lockfile and archive SHA-256 and exact file list (including `lib/providers/dsh-03.js`, `lib/providers/dsh-04.js`, and `lib/providers/shared.js`, with zero `@deepseek-ai/dsh*` packages in `dependencies`). The inventory compares package bytes against this build, allowing pnpm to omit the prepare script. Confirm exported entrypoints, declarations, locales, details, patch and icon via the installed package. Rebuild and repeat all checks after a content change. Keep the original archive outside Git.

## Collect evidence

Run both anchors (`rc3` = `0.3.0-rc.5` and `rc4` = `0.4.0-rc.1`) against the same frozen archive and results directory. For each anchor, set `key`, `CLI`, and `DSH_SOURCE` accordingly:

```sh
pnpm run test:web "$CLI" "$ARCHIVE" "$results/web-$key" "$REVISION"
pnpm run test:desktop "$DSH_SOURCE" "$ARCHIVE" "$results/desktop-$key" "$REVISION"
pnpm exec tsx tests/integration/dsh-profiles.ts "$CLI" "$ARCHIVE" > "$results/profiles-$key.jsonl"
```

Set `RC3_MODULES` and `RC4_MODULES` to the isolated `0.3.0-rc.5` and `0.4.0-rc.1` CLI dependency directories containing `@deepseek-ai/dsh-app-boot`. Set `PNPM11_BIN` to the directory containing pnpm 11.28.5. Keep [source tests](../../../docs/agents/install-sources.md) on the same clean commit and run both pnpm 11 and 12 per anchor (`sources-rc3-{11,12}.log` and `sources-rc4-{11,12}.log`). The local registry and HTTP tests serve the archive. Git and directory tests use source.

```sh
pnpm exec tsx tests/integration/dsh-compatibility.ts "$ARCHIVE" 0.2.2-rc.5,0.5.0 "$RC3_MODULES" "$RC4_MODULES" > "$results/compatibility.json"
pnpm exec tsx scripts/typecheck-dual-sdk.ts --dsh04-sdk "$RC4_MODULES"
DSH_BIN="$RC3_CLI" DSH_REPO_DIR="$DSH_RC3_REPO_DIR" node scripts/test-install-sources.ts "$ARCHIVE" > "$results/sources-rc3-12.log"
PATH="$PNPM11_BIN:$PATH" DSH_BIN="$RC3_CLI" DSH_REPO_DIR="$DSH_RC3_REPO_DIR" node scripts/test-install-sources.ts "$ARCHIVE" > "$results/sources-rc3-11.log"
DSH_BIN="$RC4_CLI" DSH_REPO_DIR="$DSH_RC4_REPO_DIR" node scripts/test-install-sources.ts "$ARCHIVE" > "$results/sources-rc4-12.log"
PATH="$PNPM11_BIN:$PATH" DSH_BIN="$RC4_CLI" DSH_REPO_DIR="$DSH_RC4_REPO_DIR" node scripts/test-install-sources.ts "$ARCHIVE" > "$results/sources-rc4-11.log"
test -z "$(git status --porcelain)"
node scripts/release.ts "$ARCHIVE" "$results"
```

Require a zero exit and `local dry run`. Check the four Linux GUI reports (`rc3` and `rc4` Web and Desktop), 12 non-GUI profile rows (`profiles-rc3.jsonl` and `profiles-rc4.jsonl`, including `sdk-preset`), compatibility (`engines.dsh: ^0.3.0-rc.1 || ^0.4.0-rc.1`, rejecting `0.2.2-rc.5` and `0.5.0`, keeping `0.4.1-rc.1` and `0.4.0-rc.1.preview` runtime-inactive), and 24 source results (`sources-rc{3,4}-{11,12}.log`) against both README tables. Check the negative path with `node scripts/release.ts "$ARCHIVE" "$(mktemp -d)"` in a separate shell. Expect exit 1, `BLOCKED` and missing filenames. For a mismatch, preserve the first diagnostic, identify the host and digest, and rerun the affected setup in a fresh directory. Keep failed attempts separate.

## Cross-platform release check and approval-gated release

The local Linux rehearsal above covers four GUI runs. For a public candidate, also collect the same Web and Desktop reports on macOS and Windows using the frozen archive. Add the directories `macos/{web,desktop}-rc{3,4}` and `windows/{web,desktop}-rc{3,4}` under the results directory. Run `node scripts/release.ts "$ARCHIVE" "$results" --cross-platform` to require all 12 GUI reports (4 Linux + 4 macOS + 4 Windows). Linux keeps the original report paths and the 12 profile rows, 24 source results, dual-SDK typecheck, and `0.2.2-rc.5` / `0.5.0` negative plus `0.4.1-rc.1` / `0.4.0-rc.1.preview` runtime-inactive compatibility checks.

Keep candidate verification strictly separated from distribution privileges:

- **Read-only candidate verification** ([candidate.yml](../../../.github/workflows/candidate.yml)): supports both manual `workflow_dispatch` and reusable `workflow_call` with `permissions: contents: read` only. It freezes one `.tgz`, exposes `version`, `archive` and `sha256` outputs, runs the 2-anchor × 3-OS (12 GUI) + 12 Linux non-GUI + 24 source + dual-SDK typecheck + `0.2.2-rc.5`/`0.5.0` compatibility matrix on isolated runners, and verifies everything with `--cross-platform`. Its `candidate` artifact holds the exact bytes to inspect; it can never tag, create releases or publish packages.
- **Approval-gated official release** ([release.yml](../../../.github/workflows/release.yml)): manual `workflow_dispatch` with a required `version` input. Its read-only `preflight` job verifies stable semver format, `package.json` match and absence of existing Git tag, GitHub Release and npm version; its `candidate` job reuses `./.github/workflows/candidate.yml` with `contents: read`; only after the full matrix passes does the `publish` job wait for human approval in the protected `release` deployment environment with scoped `id-token: write` and `contents: write` permissions. After approval, it ensures npm `>= 11.5.1`, verifies the downloaded `candidate` archive filename and SHA-256 against the verified outputs, publishes that exact frozen `.tgz` (`--access public --provenance`) using the `release` environment's `NPM_TOKEN` secret when present or npm OIDC Trusted Publishing when unset, creates the official non-prerelease `--latest` GitHub Release attaching the same `.tgz` and `.sha256`, and triggers best-effort `npmmirror` sync.

## Review before distribution

- Inspect `git ls-files .scratch .agents` and `git rev-list --objects --all`. Check all reachable blobs, commit messages and author metadata locally for credentials, contact information and absolute links. Inspect screenshots, image metadata, packed source maps, dependency licenses, original artwork and attribution. Report locations and counts without printing sensitive values. Escalate unresolved findings to the maintainer.
- Review [protocol](../swarm-protocol/SKILL.md), [UI](../swarm-ui/SKILL.md), [compatibility](../dsh-compatibility/SKILL.md), [integration](../dsh-integration-test/SKILL.md) and [documentation](../project-docs/SKILL.md) evidence. Keep optional services and the older Desktop Linux workaround explicit. A local run cannot qualify official installers.
- Record the inventory, commands, OS, runtime versions, sanitized reports, failures, blocked checks, omissions and justified exclusions on the local ticket. Missing required evidence or unresolved publication risks block distribution. Repository ownership, package ownership, live downloads and catalog discovery need separate authorization and verification.
