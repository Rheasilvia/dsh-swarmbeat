---
name: dsh-compatibility
description: Compare pinned DSH releases before changing SwarmBeat host adapters, client registrations, supported versions or dependency ranges.
---

# DSH compatibility

Use two exact release tags, a read-only local DSH checkout containing both tags, two trusted isolated CLI installations, a deliberately unsupported version, and one trusted SwarmBeat archive with its source revision. Work in the plugin repository. Never switch the host checkout, use personal profiles or model credentials, grant a version exemption, force an install, or publish anything.

## Trace the change

Set `DSH`, `BASE` and `TARGET` to the checkout and release tags. Capture the commit ids, inspect the matching guide and compare actual exports, consumers, status semantics, slot precedence, and lifecycle at both tags. A guide directory can name the previous release.

```sh
git -C "$DSH" rev-parse "$BASE^{commit}" "$TARGET^{commit}"
git -C "$DSH" diff "$BASE" "$TARGET" -- packages/client/ui-session-panel/src/client packages/boot/app-boot/src/plugin-compatibility.ts
git -C "$DSH" grep -n sessionPanelActivities "$TARGET" -- docs/upgrade-guide
rg 'sessionActivities|sessionPanelActivities|panel.section' src/client tests/client
```

With separate shallow checkouts, verify each tag locally and use `git diff --no-index` on the matching source directories. Exit status 1 indicates a difference.

For `dsh-v0.2.3-alpha.4` to `dsh-v0.3.0-alpha.1`, start with the [migration guide](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-alpha.1/docs/upgrade-guide/v0.2.3-alpha.4/session-panel-activities-api/guide.md). Check `activities.ts`, `sections.ts` and `island.ts`. The baseline exposes `sessionActivities.registerSource` with id and status. The target exposes `sessionPanelActivities.register` with required text and a distinct waiting state. A custom section with the same id hides native rows. Keep the section on the baseline. Record the first failure with the previous archive on the target, then verify the fix using one new archive across both hosts.

## Verify independently

Set `BASE_MODULES` and `TARGET_MODULES` to each installed CLI's dependency directory containing the DSH packages, commonly `node_modules` or `node_modules/.pnpm/node_modules`. Set `BASE_CLI` and `TARGET_CLI` to their executables. Set `ARCHIVE` and `REVISION` to the candidate and its build revision. Use absolute paths. Set `REJECTED` to a version outside the supported set.

```sh
results=$(mktemp -d)
pnpm exec tsx tests/integration/dsh-compatibility.ts "$ARCHIVE" "$REJECTED" "$BASE_MODULES" "$TARGET_MODULES" > "$results/compatibility.json"
pnpm exec vitest run tests/client/activity.test.tsx tests/client/client.test.tsx
pnpm run test:web "$BASE_CLI" "$ARCHIVE" "$results/base" "$REVISION"
pnpm run test:web "$TARGET_CLI" "$ARCHIVE" "$results/target" "$REVISION"
```

- The helper calls each installed app-boot evaluator without exemptions (accepting two or more session-store host module directories). An explicit `engines.dsh` takes precedence over peers and includes prereleases. Require acceptance on each host and rejection of the supplied negative version. It separately checks installed CLI peer versions using normal semver rules. For an earlier host without `@deepseek-ai/dsh-session-store`, verify the optional peer and pre-split `@deepseek-ai/dsh-session` exports separately.
- Check the CLI versions against the tags and all archive hashes for equality. Follow [dsh-integration-test](../dsh-integration-test/SKILL.md) for isolation and cleanup. Require actual profile installation and successful Web runs. In the target panel check three unique worker ids with matching @names, two running while one waits, three running after the mention and three done after closure, re-enable and restart. The coordinator must be absent.
- Record tags, API changes, affected features, revision, digest, per-host results, negative check and a support recommendation with sanitized logs or screenshots. Separate missing prerequisites from failures. For a mismatch inspect ranges and installed versions, then registrations and section shadowing. Repair the adapter or test input and rerun both hosts. Recommend only verified versions and surfaces. Desktop and other profiles require independent evidence.

See [ADR-0016](../../../docs/adr/0016-release-distribution-and-market-compatibility.md) and [`tests/integration/dsh-compatibility.ts`](../../../tests/integration/dsh-compatibility.ts) for the current supported host matrix and compatibility boundary contract.
