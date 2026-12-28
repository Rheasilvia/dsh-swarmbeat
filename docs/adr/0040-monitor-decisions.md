# 0040. Decide stalls before waking the Monitor

**Status** Accepted 2026-12-28

## Context

At `c312f41` the active timer checks Roster states while the passive timer also checks unfinished tasks, user input and pending delivery. An empty team can spend a Turn. A single user wait can hide other blocked tasks. A Monitor report can reset its own incident. A decision can expire while a session attaches or the Coordinator's messages coalesce.

Antigravity's role design gives an observer a periodic inspection and a bounded, cited nudge. Its host-side implementation also demonstrates suppressing repeated alerts during one quiet window. SwarmBeat has both an independent role and enough structured evidence to decide when an inspection would be useful.

## Decision

Use [one work assessment](../specs/monitor-decisions.md) for both modes. The Host owns one clock and checks work before dispatch. The Monitor owns the judgment about what to report. Keep the existing active cadence and passive threshold. A virtual system author would bypass role and seat policy. A model-driven poll would spend a request before it could decline.

Keep passive diagnostics in memory. Store only the last dispatched active incident in the optional runtime field `monitor_tick_key`. Interpret missing keys as no recorded Tick. Old passive alerts can be recomputed. No change to Board routes, tool schemas or model instructions is required.

Bind permission to the executor, session, current work and one report sequence. Recheck the permission on append and on delivery. Preserve [exact recipients and admission](0036-explicit-board-delivery.md) and [independent review](0039-independent-review.md).

In a Desktop trial, a Monitor subscribed to all activity and spent three Turns on review traffic addressed to other members. The Host dispatched zero Ticks. Limit Monitor waits to addressed posts at the shared wake policy, including previously saved subscriptions. This keeps independent inspections available without making every progress update a reason to inspect.

## Consequences

An unchanged incident stays quiet even if the Monitor declines to post. New Board evidence or changed work can justify another inspection. A dispatch failure before handoff can retry. DSH and the runtime file do not share a transaction. A crash or storage failure after handoff can lose the checkpoint. An already admitted Turn cannot be recalled.

For informal work the Host can observe direct requests and replies, but it cannot infer intent from prose. A reviewer must distinguish a historical model response from a timer event and a scripted Tick from a billed request.
