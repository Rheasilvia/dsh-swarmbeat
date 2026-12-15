# Local Harbor evaluation of SwarmBeat

The [local runner](../tests/integration/harbor/README.md) uses a pinned DSH host, a packed plugin and separate evidence for file acceptance, worker participation and closure. The Harbor grader scores task deliverables independently of delegation (historical baselines such as 6fbcb92 could answer directly, whereas current builds require at least one task worker per /beat round). Use the explicit delegation smoke to test worker execution. A correct deliverable alone cannot qualify a fork.

The original 2026-12-13 Docker probes used scripted model responses and reproduced first-turn inheritance notices with zero inherited events. The corrected build rejects that request with `no_ended_turn`. The historical measurements below describe the original builds. The [scheduling study](specs/scheduling-policy-evaluation.md) defines the gates for changing the default policy.

## Choose the execution path

| Question                                    | Use                                                                                                                                                    | Evidence                                                     |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| Did a worker inherit the requested history? | [Protocol tests](../.agents/skills/swarm-protocol/SKILL.md) and host-level checks                                                                      | Synthetic markers and the exact child transcript boundary    |
| Did the work satisfy the task?              | [Local Harbor](https://docs.harborframework.com/tasks/overview) with a [custom installed agent](https://docs.harborframework.com/agents/custom-agents) | Hidden checks on the actual deliverable                      |
| What did each model call receive?           | The same agent with [OpenEnv Harbor](https://huggingface.co/docs/openenv/en/environments/harbor)                                                       | Captured requests and responses reconciled with DSH sessions |

The Python adapter runs on the controller. It starts DSH **inside the task container** so DSH's own filesystem tools edit the workspace being graded. One OpenEnv [rollout](https://github.com/openenv/OpenEnv/blob/v1.0.0/src/openenv/harbor/rollout.py) covers an entire Harbor trial, including all workers. A worker turn does not require a new rollout.

The probe used Python 3.12, Harbor 0.25.0, OpenEnv 1.0.0, Docker Desktop on Apple silicon, Linux arm64 containers, Node 24.24.0 and pnpm 12.29.0. The [OpenEnv 1.0.0 Harbor extra](https://github.com/openenv/OpenEnv/blob/v1.0.0/pyproject.toml#L69-L83) requires Harbor `>=0.22,<0.26`. Pin the pair together. The [documentation for Harbor's pre-integrated agents](https://docs.harborframework.com/agents/pre-integrated-agents) can describe a newer registry.

The source review used a read-only DeepSeek Harness checkout. The local tags resolved to [`0.2.2-rc.5` at `9c2670d3bc`](https://github.com/deepseek-ai/deepseek-harness/tree/9c2670d3bce5275e0d1610272958121af87787bb) and [`0.3.0-rc.1` at `bb6cdc3826`](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87). The containers used the corresponding pinned CLI packages. The host checkout and daily profiles were never mounted.

## Select a model and budget

On 2026-12-14 the authenticated DeepSeek model list returned `deepseek-flash` and `deepseek-v4-pro`. The current experiments use `deepseek-flash` with thinking disabled. This updates the original `deepseek-chat` selection in [ADR-0018](adr/0018-harbor-evaluation-architecture-and-adoption-gates.md). Prices come from the [official price table](https://api-docs.deepseek.com/quick_start/pricing/) and are pinned in the [Flash snapshot](../tests/integration/harbor/variants/pricing/flash-2026-12-14.yaml). Reserve at peak rates. Report token-based cost estimates separately from any provider invoice.

The [simple file task](../tests/integration/harbor/experiments/qualified-smoke.yaml) leaves delegation implicit. The [delegation smoke](../tests/integration/harbor/experiments/delegation.yaml) explicitly requests one worker. Both grade the same file. Keep the two plans separate. A correct file alone cannot demonstrate a successful handoff.

## Activate the plugin

The [stock OpenEnv adapter](https://github.com/openenv/OpenEnv/blob/v1.0.0/src/openenv/harbor/deepseek_harness.py) defaults to DSH `0.2.2-rc.1`, outside [SwarmBeat's host range](../package.json). It runs headless and does not install SwarmBeat. Changing the version alone leaves the entry point unresolved.

In a negative control with the plugin installed on `0.3.0-rc.1`, [headless](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/bundle/headless/src/index.ts) sent the literal `/beat` text to the model. The built-in subagent tool remained available, the swarm tool was absent and no board appeared. SDK text routing also limits slash commands to selected built-ins on [0.2.2-rc.5](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/sdk/server/src/query-input.ts) and [0.3.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/sdk/server/src/query-input.ts). [Profile startup](profile-matrix.md) alone cannot prove activation.

The working path uses a test-only Cordis driver. Build the task image with a pinned CLI and `dsh plugin --profile custom add /opt/swarmbeat.tgz`. Give every container its own HOME, DSH_HOME and DSH_AGENTS_HOME. Copy the [Harbor DSH helpers](../tests/integration/harbor/dsh/) into `/opt/probe` alongside the driver. Launch `sh /opt/probe/start.sh` in the task container. The driver performs these steps.

1. On app readiness, create one root agent in the task directory. Reconstruct any required prior turns within this trial.
2. Call the [command registry](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/interaction/commands/src/index.ts#L339-L365) with `commands.execute(agent, line, [], signal)`, where `line` is `/beat <goal>`. The [registered handler](../src/host/plugins/commands-plugin.ts) dispatches the goal. Sending a second follow-up would duplicate it.
3. Check one command start and successful settlement, the root's active swarm, the goal appearing once and the coordinator's initial tool set. Allow the coordinator to park and wake. A temporarily idle root can still have a working child.
4. Wait for completion or timeout, flush the session and stop the driver. Validate the output independently. Keep driver status, swarm completion and task acceptance as separate fields.

## Require DSH Full Access in Harbor

The [launcher](../tests/integration/harbor/dsh/start.sh) sets `DSH_PERMISSION_MODE=danger-full-access` for `dsh custom --patch /tmp/driver.yml` inside the disposable task container. Both [0.2.2-rc.5](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/bundle/base/cordis.patch.yml#L243-L276) and [0.3.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/bundle/base/cordis.patch.yml#L262-L295) support this preset. Keep it fixed across scripted and live arms. Leave personal profiles, SwarmBeat role restrictions, Docker privileges and verifier isolation unchanged.

Before creating the root, register `const permissions = observeHarborPermissions(ctx)` from [permissions.ts](../tests/integration/harbor/dsh/permissions.ts). At `agent/created` it checks the effective preset and sandbox mode (both `danger-full-access`) and approval policy (`never`) for the coordinator and every child, including fresh and forked workers. It checks again during `system-prompt/assemble` and when issuing the receipt, without repairing a child override. Save `permissions(swarm.board.allMembers())` in the receipt. A mismatch, failed check or missing member evidence invalidates the trial even if the verifier awards a positive score.

On 2026-12-14 the local probes tested the same packed `afc747c` build on both hosts. Each host produced seven valid Full Access receipts covering the two worker limits, an ended-turn fork, a cold control, two wordings and a deliberately wrong deliverable. The wrong deliverable scored zero. In a separate negative control on each host, setting the launcher to `workspace-write` failed the permission check before any coordinator or worker request. These scripted checks cover the local probes. The reusable runner remains pending.

## Configure the installed plugin

The [bundle](../cordis.patch.yml) inserts three different rows. A CLI overlay can configure the existing `swarmbeat` row and add a test driver beside it. Both the [older profile reader](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/boot/app-boot/src/profile-context.ts#L68-L84) and the [newer reader](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/boot/app-boot/src/profile-context.ts#L68-L85) apply command-line overlays after bundle, profile and home patches. The newer reader rereads overlay files on recomposition. Freeze the trial's overlay through shutdown.

This excerpt changes the live worker limit. The actual launch also supplies the model route and test driver. It leaves `swarmbeat-tools` and `swarmbeat-commands` in place.

```yaml
- id: swarmbeat
  config:
    maxLiveWorkers: 2
```

Read `ctx.get('agySwarm').getSwarm(agent.id).maxLiveWorkers` after activation. On `0.3.0-rc.1`, the same scripted coordinator attempted two adds while the first worker remained live. A cap of one produced the quota error and no second member. A cap of two produced the second member and two additional model calls. Both files passed the verifier.

The [schema](../src/host/config.ts) alone cannot confirm an effect. [Host construction](../src/host/service.ts) passes the configured worker cap, supplies a fixed 1,200 ms wake delay, and forwards `defaultWorkspaceMode` into [the orchestrator](../src/host/swarm/orchestrator/orchestrator.ts) so omitted `workspace` arguments on `swarm add` apply it for ordinary workers and verifiers while read-only `monitor` and `narrator` roles stay on `inherit`. Harbor's [pinned experiment config schema](../tests/integration/harbor/runner/schema.py) intentionally keeps excluding `defaultWorkspaceMode`, so limit the initial configuration experiments to the verified worker cap.

## Change only the wording

The [role fragments](../src/shared/prompt-builders.ts) are [bundled at build time](adr/0014-modular-markdown-prompt-fragments-and-cache-friendly-assembly.md). [Tool definitions](../src/host/plugins/tool-definitions.ts) also ship in the archive. DSH [freezes agent-loop requests](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/llm/llm/src/index.ts#L62-L78). Keep all policy selection on the evaluation controller.

### Role guidance inside DSH

Use a test-only Cordis listener on `system-prompt/assemble`. Both [`0.2.2-rc.5`](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/core/system-prompt/src/index.ts#L673-L696) and [`0.3.0-rc.1`](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/core/system-prompt/src/index.ts#L799-L834) expose the assembled sections before rendering. Await `next()` and return a copy that changes only approved text within `agy-swarm:protocol`. Preserve [the other section and all metadata](../src/host/adapter/agent-composer.ts). Reject a missing or ambiguous target. A complete registered prompt is restored after the listener runs. Check what reaches the model.

Eight scripted trials crossed two wordings with two worker caps on both hosts using the same archive. In each trial the listener handled five coordinator and four worker assemblies. The provider verified the selected text and unchanged `swarm` description in all nine requests. One auxiliary request remained outside those checks. All eight deliverables passed. The probes used a known root and ordinary worker. A general runner must also distinguish verifier, monitor and narrator roles.

The root log contained the selected passage in two `system/message` events on the older host and one on the newer host. The [DSH migration guide](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/docs/upgrade-guide/v0.2.2-rc.5/system-prompt-integrations/guide.md) explains how later messages can carry individual section updates. Reconstruct the effective instructions from surviving events and check provider input. A fixed event count or the last message alone is unreliable.

With one ordinary turn before `/beat`, a check restricted to `system` and `developer` missed all nine role passages on `0.3.0-rc.1`. The [pi-ai adapter](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/llm/llm-pi-ai/src/context.ts#L199-L210) wraps a later system update in a user-role `<system-reminder>` when the route lacks mid-conversation system support. The corrected check compared the entire rendered protocol section's SHA-256 at assembly and at the scripted provider. It observed five coordinator and four forked worker reminders. With a cold worker, the coordinator still used reminders and the worker had four leading system prompts. Keep this inspection read-only. A user can quote similar text.

### Tool descriptions and capture

Tool declarations are outside [the presentation returned by the listener](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/core/system-prompt/src/index.ts#L163-L174). The original probe changed both role text and top-level tool descriptions immediately before OpenEnv capture. Those edits reach the provider while DSH stores its original wording. Reserve that adapter for declared tool descriptions when combining it with native role edits. Keep the identity path identical for controls. Never change a schema, permission, user message, brief, tool result or prior turn.

One further trial per tag combined native role edits, a changed `swarm` description and a fork after a recorded turn. Both produced identical role-section digests across hosts and nine provider-visible tool edits each. The older CLI sent the nine sections in system messages. The newer CLI used reminders. A proxy that matches system strings alone cannot cover both paths.

A custom subclass of [`InterceptDeepSeekHarness`](https://github.com/openenv/OpenEnv/blob/v1.0.0/src/openenv/harbor/seams.py#L1018-L1116) kept the capture routing and replaced installation and execution. The controller bound the capture application to loopback and advertised `host.docker.internal` to Docker Desktop. Verify reachability on other hosts. The [direct forwarder](https://github.com/openenv/OpenEnv/blob/v1.0.0/src/openenv/core/harness/capture/forwarding.py#L103-L122) otherwise advertises its own loopback address. No public tunnel was needed.

The [Harbor 0.25 job summary](https://github.com/harbor-framework/harbor/blob/v0.25.0/src/harbor/models/job/result.py#L59-L66) groups by agent, model and dataset. Two policies passed as different arguments can collapse into the same mean. Keep raw trial IDs and join them using the [experiment manifest](specs/scheduling-policy-evaluation.md#paired-execution).

## Original transport and grading controls

The archive was SwarmBeat `0.1.3` from `b7bf5e216aa6bf610738d5df23ac9b266e823ba7`, SHA-256 `7395db354edabc3520cbc5c5d449609079e8a88356934700478eb7d000ac28e9`. The task requested a retry limit of two in `/app/answer.json`. Scripted replies directed a cold start, a board read, a file write, an addressed report and an unaddressed coordinator `[done]`.

Seven scripted checks produced the expected results. The two deliberate failures tested the verifier. They carry no evidence about policy quality.

| External wording                               | Worker output | DSH `0.2.2-rc.5` reward | DSH `0.3.0-rc.1` reward |
| ---------------------------------------------- | ------------- | ----------------------- | ----------------------- |
| Unchanged                                      | Two retries   | 1                       | 1                       |
| Coordinator, worker and tool description       | Two retries   | 1                       | 1                       |
| Unchanged                                      | Five retries  | 0                       | 0                       |
| Worker only, supplied as a separate single run | Two retries   | Unrun                   | 1                       |

Each check recorded one command start, one successful command settlement and a finished swarm. OpenEnv recorded ten calls per check across three conversation roots. The scripted provider observed five coordinator calls, four worker calls and one auxiliary call. There was no independent ATIF trace. Use DSH session evidence to establish actual forks.

In each combined edit, the provider saw the new coordinator wording five times, worker wording four times and `swarm` description nine times. A third policy supplied in a separate manifest changed only the four worker requests. These counts verify delivery. The scripted model followed the same decisions throughout.

A separate failed setup attempt exposed an important reporting issue. An error in the scripted provider caused a nonzero driver exit and a graded zero. OpenEnv still returned `ok=true` with a warning. Check the [underlying trial exception](https://github.com/openenv/OpenEnv/blob/v1.0.0/src/openenv/harbor/rollout.py#L154-L186) and activation evidence before counting a loss.

For the [separate verifier](https://docs.harborframework.com/tasks/separate-verifier), the task declared `/app/answer.json` as an artifact. A fresh environment with networking disabled checked the file and the absence of the driver's temporary files. Keep tests, reference answers and the experiment manifest out of the agent image.

## Change the implementation independently

On `0.3.0-rc.1` a second probe crossed both role wordings with two builds at `maxLiveWorkers: 2`. A temporary source copy changed [wake scheduling](../src/host/wake/engine.ts) to skip the coalescing delay for a direct mention. Only `lib/index.js` and its source map differed between the packages. Both reported version `0.1.3`. The fixture archive SHA-256 was `ba78b67b6665efc9f5e35295fafb6c28574224a34a741654c6fbdd6d3490268e`. In all four trials the installed host entry matched the expected bytes from its archive.

| Scripted time interval    | Shipped wording | Edited wording |
| ------------------------- | --------------: | -------------: |
| Original build            |        1,230 ms |       1,231 ms |
| Immediate mention fixture |           19 ms |          18 ms |

The controller measured from the provider receiving the worker request that elicited its report to receiving the next coordinator request that elicited a board read. This includes transport and tool execution. Each cell ran once and all four files passed. These observations show that distinct code ran. They cannot establish a speedup for real work or the cost of losing coalescing under concurrent reports.

## Verify history separately

On both tags, asking for `fork: coordinator` during the first root turn created a worker with `fork_of: coordinator` and a visible `<fork_notice>`. Its session reported `isSeeded: false` and `inheritedEventCount: 0`. The worker could still complete the self-contained assignment and receive reward 1. Under the [explicit fork contract](specs/explicit-forks.md), this request must instead return a no-history result before starting a worker.

For a positive control on each tag, the driver completed an ordinary root turn containing a synthetic private marker, captured the events through `turn/end` and then issued `/beat`. With a coordinator fork, the worker's inherited prefix matched the source event for event and the provider saw the marker. With a cold start, the worker inherited zero events and the marker was absent. The driver also read the flushed root log with a read-only persistence handle. The exact prefix length varied across attempts. Always compare against that attempt's own source.

The current replay independently verifies cold, warm and missing-history behavior before the scheduling study. Its positive control checks the exact source prefix through the last ended turn. It cannot establish freshness of historical transcripts that lack a recorded end boundary, nor can it guarantee that model context compression preserves every token.
