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

Between `^0.3.0-rc.1 || ^0.4.0-rc.1` anchors (`0.3.0-rc.5` and `0.4.0-rc.1`), inspect `docs/upgrade-guide`, `packages/core/agent`, `packages/core/session-data`, `packages/session/session-environment`, `packages/sandbox/sandbox-policy`, `activities.ts`, `sections.ts`, and `island.ts`. Check `sessionPanelActivities.register` with required text and waiting states, and ensure no custom section with the same id shadows native rows (legacy `sessionActivities.registerSource` and custom section shadowing are `0.2.x`-only and were dropped in [ADR-0026](../../../docs/adr/0026-drop-dsh-0-2-compatibility.md)). Keep `0.3` and `0.4` host API adapters isolated under `src/host/providers/` per [ADR-0033](../../../docs/adr/0033-dsh-host-admission-and-adapters.md). Record the first failure with the previous archive on the target, then verify the fix using one new archive across both hosts.

## Verify independently

Set `BASE_MODULES` (`0.3.0-rc.5`) and `TARGET_MODULES` (`0.4.0-rc.1`) to each installed CLI's dependency directory containing the DSH packages, commonly `node_modules` or `node_modules/.pnpm/node_modules`. Set `BASE_CLI` and `TARGET_CLI` to their executables. Set `ARCHIVE` and `REVISION` to the candidate and its build revision. Use absolute paths. Set `REJECTED` to comma-separated versions outside the declared range (`0.2.2-rc.5,0.5.0`).

```sh
results=$(mktemp -d)
pnpm exec tsx tests/integration/dsh-compatibility.ts "$ARCHIVE" 0.2.2-rc.5,0.5.0 "$BASE_MODULES" "$TARGET_MODULES" > "$results/compatibility.json"
pnpm exec tsx scripts/typecheck-dual-sdk.ts --dsh04-sdk "$TARGET_MODULES"
pnpm exec vitest run tests/client/activity.test.tsx tests/client/client.test.tsx
pnpm run test:web "$BASE_CLI" "$ARCHIVE" "$results/base" "$REVISION"
pnpm run test:web "$TARGET_CLI" "$ARCHIVE" "$results/target" "$REVISION"
```

- The helper calls each installed app-boot evaluator without exemptions (accepting both `0.3.0-rc.5` and `0.4.0-rc.1` host module directories). An explicit `engines.dsh: ^0.3.0-rc.1 || ^0.4.0-rc.1` takes precedence over peers and includes prereleases. Require acceptance on each anchor host, rejection of the supplied negative versions (`0.2.2-rc.5,0.5.0`), and runtime-inactive gating of installable-but-unadmitted 0.4 prereleases (`0.4.1-rc.1` and `0.4.0-rc.1.preview`) on both the packed host and packed client bundles. It separately checks all declared peer dependencies using normal semver rules (`includePrerelease: false`) and asserts zero `@deepseek-ai/dsh*` runtime `dependencies`.
- Check the CLI versions against the tags and all archive hashes for equality. Follow [dsh-integration-test](../dsh-integration-test/SKILL.md) for isolation and cleanup. Require actual profile installation and successful Web runs. In the target panel check three unique worker ids with matching @names, two running while one waits, three running after the mention and three done after closure, re-enable and restart. The coordinator must be absent.
- Record tags, API changes, affected features, revision, digest, per-host results, negative and runtime-inactive checks, and a support recommendation with sanitized logs or screenshots. Separate missing prerequisites from failures. For a mismatch inspect ranges and installed versions, then provider selection, registrations, and section shadowing. Repair the adapter or test input and rerun both hosts. Recommend only verified versions and surfaces. Desktop, dual-anchor Fork/upgrade runs, and other profiles require independent evidence.

See [ADR-0033](../../../docs/adr/0033-dsh-host-admission-and-adapters.md), [ADR-0026](../../../docs/adr/0026-drop-dsh-0-2-compatibility.md) (with historical release context in [ADR-0016](../../../docs/adr/0016-release-distribution-and-market-compatibility.md)), and [`tests/integration/dsh-compatibility.ts`](../../../tests/integration/dsh-compatibility.ts) for the current supported host matrix and compatibility boundary contract.
