# 0033. Load one DSH adapter from a single SwarmBeat bundle

**Status: Implemented (local macOS dual-anchor verified; Linux/Windows cross-platform CI matrix pending workflow run)** (accepted 2026-12-27; see [Verified candidate evidence](../specs/dsh-0-3-0-4-compatibility.md#verified-candidate-evidence)). Linux (`ubuntu-24.04` Landlock) and Windows (`windows-2025` `windows-acl`) cross-platform matrix runs execute via [`.github/workflows/candidate.yml`](../../.github/workflows/candidate.yml) prior to release publication.

A DSH upgrade can keep the installed SwarmBeat archive. The 0.4 Agent API rejects the seeded creation call that 0.3 accepts, and its request middleware reports successful attempts as well as failures. Keep the single [Bundle](0001-dsh-single-bundle-deep-modules.md) and let the Host entry select one private Cordis plugin for the running release before it registers any swarm service.

## Decision

The Host evaluates one version table per plugin activation. Each entry loads a private adapter for one DSH line. An adapter translates session creation, request completion and delegated execution policy. The existing orchestration boundary retains Fork Point selection, transcript repair, assignment, membership and cleanup. Both lines use the same Board, migration service and Web/Desktop client.

Keep three separate answers for each release.

- The **Declared Compatibility Range** admits the 0.3 line from `0.3.0-rc.1` and the 0.4 line from `0.4.0-rc.1` at installation.
- **Runtime Compatibility** retains the existing 0.3 policy. For 0.4 it admits stable releases and only `0.4.0-rc.N` with a positive integer `N`. DSH's [range evaluator](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/packages/boot/app-boot/src/plugin-compatibility.ts#L51-L61) includes prereleases. An installable `0.4.1-rc.1` must therefore stay inactive. The independently loaded client applies the same rule before registering UI.
- The **Verified Host Matrix** records the exact builds exercised with one candidate archive. Later admitted releases can run before they have individual test results.

The first release supports local execution. Each isolated Worker may write only to its assigned workspaces. Refuse work when the effective host or writable directories cannot be established. Preserve the caller's authority independently of the member supplying the Transcript.

## Alternatives and consequences

| Approach                                     | Benefit                                                                               | Cost or failure mode                                                                                                                                                                                           |
| -------------------------------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One Bundle with one selected Cordis provider | A Host-only upgrade needs just a restart. Both lines share orchestration and storage. | Check both SDKs and prove that the unselected module never loads.                                                                                                                                              |
| Separate packages or release lines           | Each build has one SDK and can ship fixes independently.                              | Upgrading DSH can require selecting and installing a different plugin. Fixes can diverge.                                                                                                                      |
| Two public providers selected in YAML        | Operators can see and control each entry.                                             | [Per-entry enablement](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/packages/boot/plugin-manager/src/patch.ts#L48-L74) can override a conditional switch. Both or neither could start. |
| Load both providers and probe capabilities   | Handles independently available optional services.                                    | Both import graphs must load. Even [0.3 has `createFromData`](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.5/packages/core/agent/src/index.ts#L482-L502), with a different contract.     |
| Check the version inside each operation      | Small initial change for one API difference.                                          | Creation, middleware and policy checks can choose inconsistent behavior. Every new host call repeats the decision.                                                                                             |

Continue probing optional Profile capabilities inside the selected provider. Keep the release decision at the entry point.

This changes the single-host range and matrix in [ADR-0026](0026-drop-dsh-0-2-compatibility.md) while keeping 0.2 excluded. It changes the creation mechanism in [ADR-0017](0017-explicit-forks-and-transcript-boundaries.md) while retaining its observable Fork contract. If either Host fails that contract, withhold 0.4 support.

## Bundle and tarball size budget amendment (amends ADR-0025)

Splitting host execution into lazy provider chunks (`lib/providers/dsh-03.js`, `lib/providers/dsh-04.js`, and `lib/providers/shared.js`) alongside the cumulative feature additions since [ADR-0025](0025-css-modules-bundle-and-ci-optimization.md) (Plan C tasks/verdicts/replay, Stage Browser, Hive Graph, in-chat Settings Popover, five Role Avatars, format-driven Board and WAL-safe SQLite migration, Turn Index, and verified historical `/beat` command matching) requires recalibrating the [ADR-0025](0025-css-modules-bundle-and-ci-optimization.md) bundle and packed `.tgz` caps enforced by [`tests/integration/bundle.test.ts`](../../tests/integration/bundle.test.ts) and [`tests/integration/release.test.ts`](../../tests/integration/release.test.ts):

| Artifact                  | Measured raw | Measured gzip-9 | Calibrated raw cap              | Calibrated gzip-9 cap | Rationale                                                                                                        |
| ------------------------- | ------------ | --------------- | ------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `lib/index.js`            | ~403.6 KB    | ~125.0 KB       | `412_000` B                     | `129_000` B           | Shared orchestration, format-driven Board/SQLite migration, Turn Index, and admission table.                     |
| `lib/providers/dsh-03.js` | ~4.1 KB      | ~1.8 KB         | `16_000` B                      | `6_000` B             | Lazy DSH 0.3 provider chunk; never loaded on 0.4 hosts.                                                          |
| `lib/providers/dsh-04.js` | ~13.8 KB     | ~4.2 KB         | `22_000` B                      | `7_000` B             | Lazy DSH 0.4 provider chunk (`sessionData`, `execHostPolicy`, boundary guards).                                  |
| `lib/providers/shared.js` | ~11.8 KB     | ~3.7 KB         | `12_000` B                      | `4_000` B             | Shared line-agnostic provider helpers and working-directory isolation guards factored out of both providers.     |
| `lib/client.js`           | ~528.1 KB    | ~148.9 KB       | `532_000` B                     | `151_000` B           | Single-file CJS client bundle with CSS Modules, runtime gating, Turn Index, and Stage/Graph.                     |
| `lib/commands.js`         | ~1.6 KB      | ~0.8 KB         | `2_000` B                       | `1_000` B             | Narrow `/swarmit` command entry with tree-shaken `@shared` schemas.                                              |
| `lib/tools.js`            | ~0.2 KB      | ~0.15 KB        | `256` B                         | `256` B               | Thin host tools entry.                                                                                           |
| Packed `.tgz` archive     | ~330–345 KB  | —               | `MAX_TARBALL_BYTES = 348_000` B | —                     | Covers minified JS, bundled `.d.ts`, `lib/prompts.br`, locales, docs, and lazy providers with zero `.map` files. |

All [ADR-0025](0025-css-modules-bundle-and-ci-optimization.md) structural invariants remain unchanged: zero `.map` files in the archive, `minify: true`, deterministic CSS Module order (`tokens` → `primitives` → lexicographical), and tree-shaken `lib/commands.js`.

[ADR-0037](0037-private-workspace-ownership.md) amends the host entry and archive limits for explicit delivery and workspace safeguards. The provider, client and auxiliary bundle limits remain in force.
