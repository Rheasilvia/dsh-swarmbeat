---
name: release
description: Rehearse a SwarmBeat release locally, inspect a packed candidate and verify the matching DSH matrix and source evidence before distribution.
---

# SwarmBeat release rehearsal

Use a clean, trusted Git checkout with full history, Linux x64, Git, tar, Node 24.24.0 and pnpm 12.29.0. Prepare the isolated [Web and Electron installations](../dsh-integration-test/SKILL.md) for each tag. Use only temporary homes and scripted models. Stop on failed commands. Never sign in, read personal credentials, edit daily profiles, rewrite history, change remotes, tag, push, publish or submit listings.

## Freeze one candidate

Run from the repository root. Set `DSH_REPO_DIR` to the built 0.2.3-alpha.4 host. The pack smoke accepts the chosen archive directly. Without an argument it builds a separate temporary archive.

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

Run this block three times. Set `key` to `rc` for 0.2.2-rc.5, `base` for 0.2.3-alpha.4 and `alpha` for 0.3.0-alpha.1. Set `CLI` and `DSH_SOURCE` to the corresponding absolute executable and built checkout. Use the same results directory.

```sh
pnpm run test:web "$CLI" "$ARCHIVE" "$results/web-$key" "$REVISION"
pnpm run test:desktop "$DSH_SOURCE" "$ARCHIVE" "$results/desktop-$key" "$REVISION"
pnpm exec tsx tests/integration/dsh-profiles.ts "$CLI" "$ARCHIVE" > "$results/profiles-$key.jsonl"
```

Set `BASE_MODULES` and `TARGET_MODULES` to the isolated baseline and 0.3.0-alpha.1 CLI dependency directories containing `@deepseek-ai/dsh-app-boot`. Set `DSH_BIN` to the baseline CLI and `PNPM11_BIN` to the directory containing pnpm 11.28.5. Keep [source tests](../../../docs/agents/install-sources.md) on the same clean commit. The local registry and HTTP tests serve the archive. Git and directory tests use source.

```sh
export DSH_BIN DSH_REPO_DIR
pnpm exec tsx tests/integration/dsh-compatibility.ts "$ARCHIVE" 0.3.0-alpha.2 "$BASE_MODULES" "$TARGET_MODULES" > "$results/compatibility.json"
node scripts/test-install-sources.ts "$ARCHIVE" > "$results/sources-12.log"
PATH="$PNPM11_BIN:$PATH" node scripts/test-install-sources.ts "$ARCHIVE" > "$results/sources-11.log"
test -z "$(git status --porcelain)"
node scripts/release.ts "$ARCHIVE" "$results"
```

Require a zero exit and `local dry run`. Check the six GUI reports, 16 profile rows and 12 source results against both README tables. Check the negative path with `node scripts/release.ts "$ARCHIVE" "$(mktemp -d)"` in a separate shell. Expect exit 1, `BLOCKED` and missing filenames. For a mismatch, preserve the first diagnostic, identify the host and digest, and rerun the affected setup in a fresh directory. Keep failed attempts separate.

## Cross-platform release check

The local Linux rehearsal above covers six GUI runs. For a public candidate, also collect the same three Web and three Desktop reports on macOS and Windows using the frozen archive. Add the directories `macos/{web,desktop}-{rc,base,alpha}` and `windows/{web,desktop}-{rc,base,alpha}` under the results directory. Run `node scripts/release.ts "$ARCHIVE" "$results" --cross-platform` to require all 18 reports. Linux keeps the original report paths and the profile, source and compatibility checks.

The manual [candidate workflow](../../../.github/workflows/candidate.yml) performs this check on isolated runners. Its `candidate` artifact holds the bytes to inspect. Keep distribution separate. The workflow cannot create releases, push tags or publish packages.

## Review before distribution

- Inspect `git ls-files .scratch .agents` and `git rev-list --objects --all`. Check all reachable blobs, commit messages and author metadata locally for credentials, contact information and absolute links. Inspect screenshots, image metadata, packed source maps, dependency licenses, original artwork and attribution. Report locations and counts without printing sensitive values. Escalate unresolved findings to the maintainer.
- Review [protocol](../swarm-protocol/SKILL.md), [UI](../swarm-ui/SKILL.md), [compatibility](../dsh-compatibility/SKILL.md), [integration](../dsh-integration-test/SKILL.md) and [documentation](../project-docs/SKILL.md) evidence. Keep optional services and the older Desktop Linux workaround explicit. A local run cannot qualify official installers.
- Record the inventory, commands, OS, runtime versions, sanitized reports, failures, blocked checks, omissions and justified exclusions on the local ticket. Missing required evidence or unresolved publication risks block distribution. Repository ownership, package ownership, live downloads and catalog discovery need separate authorization and verification.
