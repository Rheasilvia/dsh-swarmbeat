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

The production `lib/prompts.br` resource decreased from 8,282 to 6,963 bytes. Its [bundle limit](../../tests/integration/bundle.test.ts) is now `7_000` bytes. The individual text limits still apply. Compression can hide repetition.

Inspect both the initial system field and the system sections admitted into message history. DSH can retire the coordinator instructions on closure and admit them again on reopen. Preserve that lifecycle so ordinary chat stays outside the protocol.

Use isolated Desktop requests and session logs to verify the actual tool surface, choices, retries and outcomes after changes to model context. Report provider token usage separately. Host text, conversation history, tool results, skill loads and caching affect those counts. Character counts alone cannot establish cost or reliability gains.

## Consequences

A rare workflow may need a skill lookup. Conditional inputs may require a retry on a host with a simpler schema dialect. Each change must preserve behavior both with and without skill lookup. The extra review cost is justified by the number of requests that reuse each instruction.

See [delivery](0036-explicit-board-delivery.md) and [private workspaces](0037-private-workspace-ownership.md).
