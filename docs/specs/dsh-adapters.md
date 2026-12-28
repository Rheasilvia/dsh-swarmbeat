# DSH adapter boundaries

SwarmBeat ships one plugin for both DSH lines. [ADR-0033](../adr/0033-dsh-host-admission-and-adapters.md) defines admission and lazy loading. [ADR-0041](../adr/0041-dsh-adapter-contracts.md) defines how to check both lines independently.

## What belongs to each line

| Target | Reference SDK | Session creation                                                             | Failure hook                                | Workspace checks                                          |
| ------ | ------------- | ---------------------------------------------------------------------------- | ------------------------------------------- | --------------------------------------------------------- |
| 0.3    | 0.3.0-rc.5    | Pass the seed, prefix and parent to `agents.create`                          | `agent/request-error`                       | Pin the assigned roots and verify access                  |
| 0.4    | 0.4.0-rc.1    | Create an empty session or transfer writable SessionData to `createFromData` | Filter failures from `agent/request-finish` | Also constrain the execution host and session environment |

Each `src/host/adapter/dsh-XX/` directory exports a lazy entry and owns the SDK operations that vary. Share admission, workspace authorization, Fork repair, quotas, delivery, review, task state and UI. Route by the admitted release. Do not infer the release from the presence of a method. A missing or broken selected adapter keeps the plugin inactive. The other adapter can be absent without breaking the selected one.

## Proof for each target

1. Install the two private SDK workspaces using the lockfile. Run `pnpm run typecheck` or select a single target with `pnpm run typecheck:03` or `pnpm run typecheck:04`. Each target checks all entries, shared code, adapters, client, tests and its own contract against published declarations. The editor and unit test installation cannot satisfy a missing SDK declaration.
2. Pass the two CLI module roots to `pnpm exec tsx scripts/typecheck-dual-sdk.ts --dsh03-sdk ../rc3/node_modules --dsh04-sdk ../rc4/node_modules`. The equivalent environment variables are `DSH_03_SDK_ROOT` and `DSH_04_SDK_ROOT`. Each override replaces one target. Both CLIs omit `@deepseek-ai/dsh-client-store`. The checker reports this and supplies the exact same version from that target’s workspace. Reject missing, swapped and mixed installations. `pnpm run build:types` checks the generated declarations on both lines.
3. Use one archive for the loader, Fork, workspace boundary, profile, Web, Desktop and in-place upgrade tests. Verify the archive hash, source revision and host tags. Separate unit evidence from actual host runs. Unexercised releases inside the declared peer range remain unverified.

For a new line, add a pinned SDK workspace and contract, the private adapter, admission and loader entries, and a real host fixture. Keep the protocol unchanged unless a separate decision calls for it.
