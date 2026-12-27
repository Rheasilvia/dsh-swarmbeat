# 0033. Load one DSH adapter from a single SwarmBeat bundle

**Status: Implemented** (accepted 2026-12-27; verified locally on `darwin-arm64` with candidate `978fbf6`, archive SHA-256 `bdc61825b1362af1ebf76cc8fa72ef051a800b7dadb4566c7d4f0cc757a1e8f4`; see [Verified candidate evidence](../specs/dsh-0-3-0-4-compatibility.md#verified-candidate-evidence)). Linux and Windows cross-platform matrix runs execute via [`.github/workflows/candidate.yml`](../../.github/workflows/candidate.yml) prior to release publication.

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
