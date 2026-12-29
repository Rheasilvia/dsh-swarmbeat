# 0037. Give every private root an identity and require handoff before release

**Status** Accepted 2026-12-28

## Context

Member names can collide with generated fork suffixes. A lock permits two sequential creations to clear the same directory. Mode and member also fail to distinguish two roots during Stage publication. A same-name file in the original project can contain stale content. A private disk copy remains useful for non-Git projects, unstaged files and untracked inputs that a worktree at HEAD cannot provide.

## Decision

Allocate private roots exclusively using independent identities. Keep the actual materialization and provenance on the descriptor. Require explicit input paths for new copies, enforce isolation through allocation and restoration, and report Git failures directly. Keep legacy copies and treat simulated legacy branches as copies. Never infer ownership from a member name or synthesize a missing root.

Keep an immutable baseline outside the writable copy. A fork inherits outstanding work against the original baseline. For each path in the union of baseline and current copy, compare type, content, mode and absence. Unchanged paths impose no obligation on the destination. A changed path is handed off only when the destination matches the copy, including absence on both sides. Preserve conflicts and unknowns. Never overwrite the destination automatically.

Stage uses the exact root identity and relative path for publication and retrieval. Require an unambiguous source or verified handoff before serving bytes. Keep historical evidence if the live artifact disappears. Kill stops the member independently of file release. Release requires proof that no writer or reference still needs the root, in addition to ownership and handoff. An explicit discard is a separate decision.

## Consequences

Copies cost disk space and verification I/O. Retained work may require manual reconciliation. A metadata backup cannot recreate private file contents. Scoped copying reduces unrelated access and reports omissions. It confers no additional filesystem privileges. Legacy data without a baseline cannot establish safe automatic cleanup.

See [the contract and test matrix](../specs/delivery-and-workspaces.md) and [live Stage](0029-authoritative-stage-version-and-live-only-artifacts.md).

## Host and archive budget

This decision and [explicit delivery](0036-explicit-board-delivery.md) add host checks for ownership, input scope, handoff, root-specific previews, durable recipients and wake admission. Keep them available on both host generations without adding a dependency. The shared host entry and archive exceed the [previous limits](0033-dsh-host-admission-and-adapters.md). Keep the existing production minifier, file inventory, provider boundaries, source-map exclusion and all other JavaScript budgets.

| Artifact in bytes       |  v0.3.3 | Measured candidate |     Limit |
| ----------------------- | ------: | -----------------: | --------: |
| `lib/index.js`          | 410,229 |            433,123 | `435_000` |
| Host entry gzip level 9 | 127,297 |            134,964 | `135_500` |
| Packed archive          | 344,825 |            354,910 | `356_000` |

Stage watcher baseline-race, 10,000-entry truncation, and workspace-scoped discovery hardening calibrated the host entry gzip level 9 limit to `136_000` (measured `433,664` raw / `135,967` gzip level 9, packed archive `355,914`), keeping raw (`435_000`) and archive (`356_000`) limits unchanged.

Reproduce with the same lockfile, Node and pnpm on each revision. Run `pnpm run build`, then `pnpm --config.ignore-scripts=true pack`. The [bundle](../../tests/integration/bundle.test.ts) and [archive](../../tests/integration/release.test.ts) tests enforce these limits. [Model context](0038-model-context-budget.md) has separate, tighter limits.
