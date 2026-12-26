# 0027. Host platform layer and workspace hardening

- **Status**: Accepted
- **Implementation**: Implemented
- **Date**: 2026-12-17
- **Amends**: [ADR-0012](0012-dsh-three-domain-layout-at-aliases-and-strict-guardrails.md)
- **Related**: [ADR-0003](0003-hybrid-tier2-disk-and-dsh-projection-sync.md), [ADR-0017](0017-explicit-forks-and-transcript-boundaries.md), [ADR-0020](0020-host-deep-seams-and-single-authorities.md), [ADR-0026](0026-drop-dsh-0-2-compatibility.md)

## Context

In `dsh-swarmbeat`, Node runtime code is concentrated in nine host files across [board.ts](../../src/host/board/board.ts), [file-io.ts](../../src/host/persistence/runtime/file-io.ts), [agent-composer.ts](../../src/host/adapter/agent-composer.ts), and [manager.ts](../../src/host/workspace/manager.ts), while PR checks run on `ubuntu-24.04` and release candidates run across `ubuntu-24.04`, `macos-15`, and `windows-2025`. Under [.dependency-cruiser.cjs](../../.dependency-cruiser.cjs), `src/host/board/` and `src/host/workspace/` are sibling leaf engines forbidden from importing each other. Cross-platform inspection surfaced five classes of defects:

1. **Path canonicalization mismatches**: [agent-composer.ts](../../src/host/adapter/agent-composer.ts) compares `workingDirectory.get()` (canonicalized by DeepSeek Harness via `realpath`) against uncanonicalized `WorkspaceDescriptor.path` during explicit **Fork** verification, failing on symlinked roots such as macOS `/tmp` or `/var/folders/...`. It also re-registers the primary owned workspace through `sandboxPolicy.registerWritableRoot`, which strictly rejects symlinks (`SANDBOX_INVALID_ROOT`).
2. **Board path & atomic write fragility**: [board.ts](../../src/host/board/board.ts) derives a fallback `swarmId` via `split('/')`, which breaks on Windows backslash paths. [file-io.ts](../../src/host/persistence/runtime/file-io.ts) writes JSON using `${pid}.${Date.now()}.tmp` and an unretried `renameSync`, risking same-millisecond filename collisions, orphaned `.tmp` files on error, and transient Windows file-lock failures (`EPERM`, `EACCES`, `EBUSY`).
3. **Opaque `branch` fallback & git hygiene**: [manager.ts](../../src/host/workspace/manager.ts) mixes mode dispatch with `git`/`cpSync` execution, collapses every `git worktree add` failure (`not-git-repo`, missing `git`, no `HEAD` commit, or `git` error) into one generic `note`, omits `GIT_TERMINAL_PROMPT=0`, `GIT_CONFIG_*` scrubbing, and `-c core.hooksPath=/dev/null -c core.fsmonitor=false`, compares exclusions with case-sensitive `startsWith`, and cleans existing destinations inconsistently between `create()` and `fork()`.
4. **POSIX-only failure tests**: [workspace.test.ts](../../tests/host/workspace.test.ts) uses `chmodSync(..., 0o000)` to simulate copy failures, which does not fail under Windows ACLs or root execution.

## Decisions

### 1. Add `src/host/platform/` as the lowest host leaf engine (Amends ADR-0012)

- Create `src/host/platform/` containing `paths.ts`, `fs.ts`, and `index.ts` (adhering to kebab-case naming and zero directory-name stuttering), registered as `@host/platform` in [tsconfig.json](../../tsconfig.json) and excluded from [package.json](../../package.json) `exports`.
- Extend the unidirectional engine DAG in [.dependency-cruiser.cjs](../../.dependency-cruiser.cjs) to `platform` -> `board` / `workspace` -> `wake` -> `swarm` -> outer host, enforcing `host-platform-entrypoint-boundary` (only `src/host/platform/index.ts` reachable externally, zero `tests/` allowlists per [ADR-0020](0020-host-deep-seams-and-single-authorities.md)).
- Allow `src/host/platform/` to depend only on Node built-in modules and `@shared`.

### 2. Boundary-only path canonicalization and writable-root deduplication

- Preserve caller-spelled `WorkspaceDescriptor.path` (derived via `path.resolve()`) in `WorkspaceManager` instead of canonicalizing in the constructor, avoiding breaking changes for persisted records and callers.
- Canonicalize paths via `realpathSync.native` (falling back to the original spelling when the target does not yet exist) strictly at comparison and outbound host boundaries: path containment checks, `ACTIVE_MOUNTED_BOARDS` keying, explicit **Fork** working-directory matching in [agent-composer.ts](../../src/host/adapter/agent-composer.ts), and arguments passed to `sandboxPolicy.registerWritableRoot`.
- Perform path containment comparisons case-insensitively on `win32` and `darwin`, and case-sensitively on other platforms.
- In [agent-composer.ts](../../src/host/adapter/agent-composer.ts), skip `registerWritableRoot` for an owned workspace when the host `workingDirectory` service is available and already points to the same canonical path; retain registration when `workingDirectory` is unavailable or differs, for secondary owned workspaces, and for the **Narrator** overview directory. Update [host.test.ts](../../tests/host/host.test.ts) accordingly.
- Keep unconditional `mkdirSync(directory, { recursive: true })` inside `grantSessionWritableRoot` so externally deleted directories do not break cold **Revive** or session resume.

### 3. Cross-platform synchronous board storage and naming

- Derive the default `swarmId` in [board.ts](../../src/host/board/board.ts) via a platform-aware basename helper (falling back to `'swarm'` when empty) instead of splitting on `'/'`.
- Move `writeJsonAtomic` into `src/host/platform/`: use `process.pid` plus `randomUUID()` for sibling temp files, apply bounded synchronous retry with short `Atomics.wait` backoff on Windows transient lock errors (`EPERM`, `EACCES`, `EBUSY`) without ever unlinking the destination before renaming, and clean up the temp file on failure before rethrowing the original error.
- Provide `removeTree` in `src/host/platform/` wrapping `rmSync(..., { recursive: true, force: true })` with bounded retries for transient directory-lock errors.

### 4. Hardened `WorkspaceManager` with preserved Tier 2 `branch` fallback contract

- Keep the public interfaces of `WorkspaceManager`, `WorkspaceDescriptor` (and its Zod schema), `Board`, and `BoardOptions` unchanged.
- Dispatch workspace modes (`inherit`, `share`, `branch`) through a closed union and exhaustive `switch`.
- Cache `git` binary availability (`git-missing` vs available) per `WorkspaceManager` instance; classify `branch` `create()` failures internally into `not-git-repo`, `git-missing`, `no-commit`, and `git-error`.
- Preserve the Tier 2 reference tolerance for `create({ kind: 'branch' })`: fall back to `copyTree` on all four causes with `worktree: false` and a `note` retaining `fell back` alongside the exact reason code and concise single-line detail. Preserve strict failure in `fork()` when `sourceWorkspace.worktree === true`.
- Expand `GIT_*` environment scrubbing in [manager.ts](../../src/host/workspace/manager.ts) (`GIT_CONFIG*`, `GIT_CEILING_DIRECTORIES`, `GIT_SHALLOW_FILE`, `GIT_GRAFT_FILE`, `GIT_REPLACE_REF_BASE`, `GIT_ATTR_SOURCE`), set `GIT_TERMINAL_PROMPT=0`, `GIT_LFS_SKIP_SMUDGE=1`, and `GIT_NO_LAZY_FETCH=1`, and prepend `-c core.hooksPath=/dev/null -c core.fsmonitor=false` to `git` commands.
- Unify pre-existing destination cleanup between `create()` and `fork()` through `cleanupWorktreeDest` backed by `removeTree`, and replace `startsWith` containment checks in `copyTree` with canonicalized, case-aware containment checks.

### 5. Narrow test-injection seams instead of OS-specific filesystem tricks

- Accept optional `deps` on `@host/platform` primitives so `tests/host/platform.test.ts` can verify Windows/macOS path rules, `renameSync` lock retries, temp cleanup, and `removeTree` retries on any host OS.
- Add a narrow optional internal injection field on `WorkspaceManagerOptions` (not re-exported from `src/index.ts`) for injecting platform, git execution, and copy/remove hooks, replacing `chmodSync(..., 0o000)` in [workspace.test.ts](../../tests/host/workspace.test.ts). Leave `BoardOptions` unchanged.

### 6. Keep `GLOSSARY.md` unchanged and roll out in two PRs

- Do not add generic filesystem or platform utility terms to `GLOSSARY.md`.
- Ship in two PRs: PR 1 (`fix/host-platform-and-path-hygiene`) introduces `src/host/platform/`, updates [board.ts](../../src/host/board/board.ts), [file-io.ts](../../src/host/persistence/runtime/file-io.ts), [agent-composer.ts](../../src/host/adapter/agent-composer.ts), `tests/host/platform.test.ts`, [host.test.ts](../../tests/host/host.test.ts), [AGENTS.md](../../AGENTS.md), and ADR-0027 doc-link coverage; PR 2 (`dev/workspace-manager-hardening`) refactors [manager.ts](../../src/host/workspace/manager.ts) (extracting a private git helper inside `src/host/workspace/` if needed to stay under the 400-line cap) and updates [workspace.test.ts](../../tests/host/workspace.test.ts).

## Considered Options

- **Duplicating small helpers in `board/` and `workspace/` vs `src/host/platform/`**: Rejected duplication because canonical path comparison, retry-backed removal, and atomic JSON writes share identical cross-platform invariants and deserve one tested owner.
- **Canonicalizing `WorkspaceManager` `root`/`baseDir` in the constructor**: Rejected to avoid breaking existing callers and historical `members.json` path strings that expect caller-supplied paths.
- **Failing closed on `git-missing` / `git-error` in `create({ kind: 'branch' })`**: Rejected to preserve the established Tier 2 fallback contract (`fell back`) while still surfacing exact diagnostic reasons.
- **Injecting `Board` and `WorkspaceManager` into `SwarmOrchestrator` or expanding CI PR matrix to 3 OSes**: Deferred because neither has a second production implementation yet, and `@host/platform` + `WorkspaceManagerOptions` test hooks cover cross-platform branches deterministically on Linux.

## Consequences

- Explicit **Fork** and writable-root registrations succeed across symlinked OS directories (macOS `/tmp`, `/var/folders/...`, symlinked `DSH_HOME`) without breaking existing `WorkspaceDescriptor.path` expectations.
- **Board** atomic writes and workspace removals become resilient to Windows transient file locks and backslash paths, with zero breaking changes to public plugin exports.
- Every cross-platform path rule, lock-retry path, and workspace failure branch becomes deterministically unit-testable on Linux CI without `chmodSync(0o000)` hacks.
