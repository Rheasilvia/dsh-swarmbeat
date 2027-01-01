# 0038. Keep recurring model context small

**Status** Accepted 2026-12-28

## Context

SwarmBeat sends role instructions and tool definitions on repeated model requests. A short example in a shared prompt can affect every worker and every turn. An instruction about who may wake a member also cannot enforce that rule. The delivery regression and the new copy inputs both have authoritative solutions in the host.

## Decision

Use these options in order.

1. Enforce invariants in the host. Give the relevant roles concise tool schemas with types, required fields, allowed values and any conditional requirement. Return a precise correction for invalid calls. For example, `post_message.to` is required on new posts. The add tool documents `paths` for a fresh copy and the host checks when it applies.
2. Keep occasional workflows, examples, exceptions and troubleshooting in an on-demand role skill. Give other roles no catalog entry for that skill. Test the inline fallback on hosts without skill lookup. Supply request-specific facts once in the assignment or operation result.
3. Use a system prompt only for a role boundary or a decision needed throughout the role's work. Keep its static prefix stable. Isolate indispensable runtime facts, such as identity and authorized directory, from that prefix. Do not add tool call examples, field lists, or instructions to simulate host enforcement.

Treat **every increase** as a design decision. Before proposing one, reproduce the failure and try the earlier options. Document which roles and variants need the change, the failed alternatives, the smallest wording that works, before and after sizes, and behavior observed with the model. Remove obsolete or redundant text, including inherited instructions. Review the change even if the total still fits a ceiling. Changing a test ceiling requires the same evidence.

## Verification

Run `pnpm exec vitest run tests/host/agent`. The [role matrix](../../tests/host/agent/roles-prompts.test.ts) checks all five public identities across the three prompt variants. It caps the static protocol, assembled system text, fallback with skill lookup disabled, serialized role tools, and wrapped tools plus the skill catalog separately. A saving in one component does not excuse growth in another. The [assembly tests](../../tests/host/agent/prompts.test.ts) also cover conditional channel text and role boundaries. Keep tests for substantive behavior when moving guidance.

The initial comparison uses the same fixture inputs with the v0.3.3 release and this change. Each pair shows the earlier and revised JavaScript string lengths for the base variant. Tools exclude the provider wrapper and skill catalog.

| Role        |        System | Without skill lookup | Tool definitions |
| ----------- | ------------: | -------------------: | ---------------: |
| Coordinator | 3,095 → 2,261 |        5,227 → 4,128 |    8,368 → 7,943 |
| Worker      | 1,362 → 1,004 |        2,840 → 2,182 |    6,196 → 5,786 |
| Verifier    |   1,100 → 816 |          1,100 → 816 |    4,262 → 4,034 |
| Monitor     | 1,915 → 1,180 |        1,915 → 1,180 |    3,021 → 2,796 |
| Narrator    |   1,154 → 763 |        3,991 → 3,530 |    2,690 → 2,591 |

The production `lib/prompts.br` resource decreased from 8,282 to 6,963 bytes. Its [bundle limit](../../tests/integration/bundle.test.ts) at that point was `7_000` bytes. The individual text limits still apply. Compression can hide repetition.

Inspect both the initial system field and the system sections admitted into message history. DSH can retire the coordinator instructions on closure and admit them again on reopen. Preserve that lifecycle so ordinary chat stays outside the protocol.

Use isolated Desktop requests and session logs to verify the actual tool surface, choices, retries and outcomes after changes to model context. Report provider token usage separately. Host text, conversation history, tool results, skill loads and caching affect those counts. Character counts alone cannot establish cost or reliability gains.

## Member control amendment, 2027-01-01

A coordinator received an instruction to stop a waiting worker and wake a verifier. It searched for a reversible operation and chose permanent `kill`. The previous tool exposed no offline transition and accepted a model-written reason without direct user confirmation. An optional skill lookup comes too late if the first call removes a member.

Expose `stop` and the distinction between waiting, stopped, manually paused and permanently removed members in the [swarm tool](../../src/host/agent/tools/swarm.json). DSH declares required properties on a single parameter map. Only `action` applies to every call. Keep each conditional requirement in a complete field description, including the coordinator and worker variants of `name` and `brief`. Project only the actions and fields available to that role. Preserve the board filter descriptions and explain the dependency of `direction` on `member`. The host independently checks the current user instruction, target identity and execution state. Permanent removal requires separate confirmation.

In isolated DeepSeek API trials a coordinator tried to wake an offline verifier after a standby report, tried `resume` after rejected delivery and attempted to assign a verifier as a task owner. Host checks prevented incorrect state changes, but the model spent extra calls on recovery. Put the eligibility rule directly on `post_message.to`, explain reviewer assignment on `swarm_task.owner` and reserve `resume` for manual pauses. A separate first-call probe prefixed a stop instruction with an earlier activation message. Explicitly exclude earlier messages and injected context from `instruction`. Only the coordinator sees these instructions. Two standby trials with just the delivery field changed, with and without a past wake, ended without a verifier call. These observations motivate the changes and do not estimate an error rate.

An isolated replay with the Desktop tool set and no previous stop example reached the right member states but also created an unnecessary independent review task for standby. Explain on `swarm` that a direct request to wake an existing member for standby requires only a directed message and no task changes. The same scenario at high and max effort then used `stop` and `post_message` without creating a task or assigning a reviewer. Desktop can defer board tools until an in-history tool addition. Verify that the request activates the definitions it exposes.

The same fixtures at `5b7088c` and with member control give these JavaScript string lengths. The last column includes function wrappers and the skill catalog with channels enabled. The revised enabled counts set the two tool ceilings per role. Static instructions, system text and the fallback without skill lookup are unchanged for all three prompt variants. The packaged role skills are unchanged.

| Role        | Channels enabled | Channels disabled | Wrapped with catalog |
| ----------- | ---------------: | ----------------: | -------------------: |
| Coordinator |   7,940 → 10,602 |     7,553 → 9,889 |       8,230 → 10,892 |
| Worker      |    5,783 → 7,010 |     5,396 → 6,297 |        6,038 → 7,265 |
| Verifier    |    4,034 → 4,048 |     3,891 → 3,905 |        4,189 → 4,203 |
| Monitor     |    2,796 → 2,810 |     2,653 → 2,667 |        2,920 → 2,934 |
| Narrator    |    2,591 → 2,605 |     2,523 → 2,537 |        2,785 → 2,799 |

An isolated DSH Desktop `0.4.0-rc.2` run compared the direct-delivery package before and after member control. The [loopback provider](../../tests/integration/web/provider.ts) captured the first coordinator and worker requests in the [same scenario](../../tests/integration/web/tell.ts). Request sizes measure reserialized JSON and can vary with session metadata.

| Request     | `swarm` characters | All tool characters | Full request bytes |
| ----------- | -----------------: | ------------------: | -----------------: |
| Coordinator |      2,500 → 4,727 |     33,615 → 35,996 |    67,289 → 69,668 |
| Worker      |      1,589 → 2,801 |     34,630 → 35,857 |    64,174 → 65,401 |

The [member control scenario](../../tests/integration/web/member-control.ts) checks the actual control, routing, review and board filter descriptions, stops the worker, wakes the verifier and then addresses the same worker again. With both members present the coordinator request measured 39,535 tool characters and 78,563 bytes overall. The provider scripts these decisions. The run establishes tool availability and host behavior. It cannot measure autonomous model error rates or token costs.

Preserve complete instructions even when they exceed an earlier packing estimate. The compressed resource grew from 6,953 to 7,962 bytes and the local archive from 371,638 to 372,913 bytes. Set the resource ceiling to `8_000` and the [archive ceiling](../../tests/integration/release.test.ts) to `373_000` bytes. Keep JavaScript ceilings unchanged. Continue checking the decoded resource against the source files so compression cannot silently remove instructions.

## Desktop review handoff amendment, 2027-01-01

On Desktop `0.4.0-rc.2`, members addressed four reports to the host label `lead` and one report never arrived. Two authors sent `summary` in a progress update. An idle verifier subscribed to unrelated messages, starting two extra turns. Another review searched sibling projects and host storage for missing proof. A coordinator closed a team that the user had asked to keep active.

Put the board address, subscription default and submission fields on the corresponding tools. Keep the host's exact recipient resolution, revision checks and explicit all-posts subscription. Return dispatch guidance with the current task snapshot. A reference alone gives no ownership. The verifier's structured file paths and command working directories must remain inside the assigned workspace. This check does not inspect arbitrary shell programs.

Three existing role instructions affect decisions outside those calls. The coordinator previously had an unconditional close instruction. The author had to contact the reviewer even when the coordinator was asked to relay a submission. A verifier can invoke a native file tool before looking at the task. Clarify those boundaries in the role instructions. Keep role skills, `swarm` and `read_board` intact. In each variant, static, full and fallback text grow by 104 characters for the coordinator, 33 for the worker and 282 for the verifier. Monitor and narrator prompts are unchanged.

| Role        | Channels enabled | Channels disabled | Wrapped with catalog |
| ----------- | ---------------: | ----------------: | -------------------: |
| Coordinator |  10,602 → 11,012 |    9,889 → 10,299 |      10,892 → 11,302 |
| Worker      |    7,010 → 7,609 |     6,297 → 6,896 |        7,265 → 7,864 |
| Verifier    |    4,048 → 4,546 |     3,905 → 4,403 |        4,203 → 4,701 |
| Monitor     |    2,810 → 3,143 |     2,667 → 3,008 |        2,934 → 3,267 |
| Narrator    |    2,605 → 2,622 |     2,537 → 2,562 |        2,799 → 2,816 |

In paired DeepSeek Flash Max API requests with identical message history, the worker's standby report request grew from 9,725 to 10,357 bytes. Only changing the schemas took 10,324 bytes and was sufficient for that sample to use `@coordinator`. The progress request grew from 8,450 to 9,082 bytes and dropped the erroneous `summary`. The verifier standby request grew from 6,041 to 6,741 bytes. Both responses chose addressed posts. These are controlled one-step requests, separate from full Desktop runs.

On the first Desktop rerun the new schema reached both members, yet both chose `@lead` when the host envelope had no board sender. Supply the actual reply address with the cold assignment, including when no task exists yet. This adds 101 bytes for a coordinator in the two measured requests. Use the stored sender for helpers and preserve real members named `lead`. The stored post, recipient list and number of deliveries are unchanged.

The same rerun passed independent review and kept the team open. The verifier tried to build in a temporary copy, which the read-only sandbox rejected. State that temporary files count as writes both in the role boundary and at the pending verdict. Decline wider sandbox modes for this role. The verifier prompt grew another 82 characters and its controlled request gained 82 bytes. These increases are included in the final figures above.

Replaying the arguments of 50 recorded verifier file and shell calls exposed 15 out-of-scope structured paths and three additional parent directory reads in shell commands. Check literal parent operands relative to the working directory while allowing a subdirectory to refer to its own project's parent. The check covers all 18 examples. It cannot guarantee containment of computed paths or arbitrary code.

The decoded-resource equality test still covers every definition. The measured compressed resource grew from 7,962 to 8,378 bytes, the raw host from 455,409 to 458,100 bytes, the gzip-9 host from 142,967 to 144,022 bytes and the archive from 372,913 to 374,669 bytes. Allow `8_400`, `459_000`, `144_500` and `375_000` bytes respectively for the complete definitions, review guidance and path checks. Keep the client ceilings unchanged.

### Reading an ordinary task during dispatch

A Desktop Worker read an ordinary task with `owner: null` and revision 1. The Coordinator then assigned it at revision 2. After reading the file and posting its report, the Worker tried to mark revision 1 done. It had to recover with a second read and a second update. The dispatch guidance previously applied only to independent review.

Explain in the Worker action schema that assignment changes the revision. On an unassigned ordinary task, give a prospective owner a conditional `next_action` to recheck ownership before updating. Assigned ordinary tasks keep their existing response. Preserve the revision conflict check, the explicit assignment operation and the existing role prompts and skills.

This adds 82 characters to Worker definitions (7,609 → 7,691 with channels, 6,896 → 6,978 without, 7,864 → 7,946 wrapped with the skill catalog). Other roles are unchanged. In a controlled Flash Max request using the same recorded observations, the schema added 82 bytes and the conditional result added 176 bytes (11,635 → 11,893). Both the baseline and revised request chose `get` in this sample. The observation does not establish an error rate. The compressed resource is 8,398 bytes, the raw and gzip-9 host are 458,294 and 144,107 bytes, and the archive is 374,729 bytes. No further budget change is needed.

### Recovery guidance after a board wake

After an explicit standby request and another restart, a real Coordinator repeated the previous request on an unrelated report. The post was rejected before delivery. The Coordinator already had the constraint in `post_message.to`. The generic recovery notice and `swarm status` still suggested waking stopped members. The Coordinator announced that plan before calling status and attempted it after reading the result.

Clarify the current direct user turn in the Coordinator's `swarm` schema. On a recovered board turn, use the same current-round pending reviews for the one-time recovery notice, the live status result and the final delivery check. Keep the roster visible. Show counts per stopped reviewer to avoid copying arbitrary task IDs or an unbounded task list into the notice. A new submission can change eligibility after the notice. A status read refreshes it and the serialized post checks again. Direct user turns keep the original wake guidance.

Only the Coordinator definitions grow (11,012 → 11,085 with channels, 10,299 → 10,372 without, 11,302 → 11,375 wrapped with the skill catalog). No role prompt or skill changed for this case. In a Flash Max comparison that retained the announced plan, both the original request and the schema-only request repeated the standby post. With updated notice and status plus the schema the model parked. That request grew from 18,893 to 19,115 bytes (+73 schema, +42 notice, +107 status). These samples guide the wording. Eligibility never depends on the model following it.

With complete definitions the compressed resource rose from 8,398 to 8,425 bytes and the packed archive from 374,729 to 375,055 bytes. Allow `8_500` and `376_000` bytes respectively. The host measures 458,939 raw and 144,338 gzip-9 bytes, within the current budgets. Keep the runtime and client ceilings unchanged.

## Consequences

A rare workflow may need a skill lookup. Conditional inputs may require a retry on a host with a simpler schema dialect. Each change must preserve behavior both with and without skill lookup. The extra review cost is justified by the number of requests that reuse each instruction.

See [delivery](0036-explicit-board-delivery.md) and [private workspaces](0037-private-workspace-ownership.md).
