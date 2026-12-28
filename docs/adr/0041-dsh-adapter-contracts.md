# 0041. Check each DSH adapter against its own SDK

**Status** Accepted 2026-12-28

## Context

[ADR-0033](0033-dsh-host-admission-and-adapters.md) selects one adapter per Host. The previous build compiled against 0.3 by default. Its second program used handwritten 0.4 declarations, omitted entry points and tests, and could read 0.3 packages when the requested SDK was incomplete. Even a nonexistent `--dsh03-sdk` argument passed. A change to the common code could therefore pass one incomplete check and break an admitted Host.

## Decision

Give [each target](../specs/dsh-adapters.md) a private pnpm workspace under `types/dsh-XX` with pinned published packages and compile-time checks for the operations it uses. Build independent TypeScript programs over the same files, adding only the selected contract. Check the paths and versions of loaded declarations, including transitive imports. A CLI installation supplies the selected packages when requested. Both CLIs omit the client store, so the checker identifies and uses the pinned store for that same release.

Keep the root peer ranges for the editor, ordinary tests and emitting a single set of declarations. Verify all four published entry points against both SDKs without source aliases. Shipping a second set of declarations would force consumers to choose a version separately from the runtime.

The Host still admits a release before loading a private Cordis plugin. Each adapter owns the API calls that differ. The shared provider authorizes workspace ownership before creation, resume and binding. The Board, wake engine and independent review policy know only the common port. A static test fixture may import both adapters. The production entry imports just the selected one.

## Consequences

An SDK update changes a private manifest and the lockfile. Its checks can reveal drift in either shared code or the line-specific port. Replacing the root SDK with a newer pin would have moved the same blind spot to the other line. Maintaining separate implementations of the shared business rules would have duplicated the authorization and lifecycle tests.

The SDKs are development inputs. The published archive keeps the existing peer ranges, entry points and provider chunk names. Static checks do not prove that session restoration, local execution confinement or upgrades work. Run the same archive on both real Hosts.
