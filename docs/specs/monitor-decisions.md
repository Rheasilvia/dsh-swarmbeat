# Monitor decisions

The Host decides whether a quiet Board needs attention. The independent Monitor reads the evidence and can ask one member to act. Only the Coordinator can close a round.

## Modes

An explicit setting wins. Otherwise a live Monitor selects active mode. A Board without one defaults to passive. Changing modes preserves members. Adding a Monitor requires an active or unset mode and passes the usual seat checks.

| Mode    | Host action                                                                                    | Model work                                                             |
| ------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Off     | Stop polling and discard any open report                                                       | None                                                                   |
| Passive | Show one diagnostic after the configured quiet period, 20 minutes by default                   | None                                                                   |
| Active  | Check at the existing interval, 30 seconds by default. Require a quiet interval after progress | At most one Tick per unchanged incident, delivered to one live Monitor |

One Host clock serves the selected mode. The passive threshold applies only to passive observations. A passive poll may update the live Board projection. It cannot write files, add a member, send a message, advance a cursor or change a task. On mount the Host derives elapsed time from persisted activity before recovery changes member states. An explicit configuration command still saves the user's choice.

## Work and recipients

- Defer while the round is closing, a member is starting, work is running or a delivery is pending. Ignore observer activity. Keep manual stops, quota pauses and failed members out of the target set. Wait when no worker is available. A Tick also needs a post the Monitor can cite in this round. A reopen marker alone cannot support a report.
- Consider tasks touched in this round. Exclude completed work and individual waits on the user or an external system. A separate actionable task still counts. Direct member dependencies to the provider and pending submissions to the assigned Verifier. Missing ownership or a missing Verifier needs the Coordinator.
- Without current tasks, use recorded direct recipients and replies. A broadcast, quoted name or historical assignment cannot establish an unanswered request. A member who already responded can leave the Coordinator a decision to make.
- Identify an incident by the round, the latest non-observer post and outstanding task revisions. Reads, parking, repeated polls, retries of a committed request and the Monitor's own report cannot generate another Tick. A dormant or missing Monitor leaves the Host idle in active mode. Never create a seat or take over a review.

## Delivery and recovery

The Monitor can read the whole Board. Only posts whose recorded recipients include the Monitor can wake it through Board delivery. Resolve `swarm_wait` to `mentionsOnly: true` before checking unread posts, even when the Monitor requests all activity. Apply the same rule to earlier `anything` waits. A valid wake can still carry other visible context. The Host schedules Ticks independently.

Recheck the selected executor and incident after attaching the session. Restore the earlier wait state on a canceled or failed attempt only while the Host still owns that wake. Save the dispatched incident on the Board to avoid another Tick on remount.

A report needs a current Tick, one actionable recipient, a stall marker and a real post from this round. Check again inside serialized append. Resolve matching request IDs before checking the report limit. End the unused permission when the Monitor Turn ends. A committed report can still wake its recipient after the Monitor parks.

Recheck each wake before dispatch and after asynchronous restoration. Exclude expired alerts independently from coalesced messages. An expired queued alert with no recorded handoff appears suppressed. A confirmed admission or an unconfirmed Host attempt keeps its delivery evidence. Preserve recorded recipients and other roles' explicit subscriptions. A Monitor report never assigns work, submits evidence, accepts a verdict or closes a round.

## Tool access

Both supported DSH lines filter inherited tools with `tools.restrict`. A computer-use provider can register tools directly on an Agent, so a request may still list `cua_run_code`. Require the scoped `tools.guard` before composing a Monitor and deny both `cua_run_code` and the raw `cua` entry at dispatch. Preserve the host's program registry and execution host selection.

## Acceptance

Run the Monitor incident, mode, attachment, explicit delivery, recovery, independent acceptance and scripted stall tests. Compare Board bytes, emitted Turns, receipts and task state on original and copied snapshots. Report historical usage separately from simulated dispatch counts. A real model trial needs its own approval.

In isolated Web and Desktop runs, record whether the Monitor receives the program entry. When it does, require a SwarmBeat denial for a harmless arithmetic expression followed by a successful Board read. Record an absent entry separately from an exercised denial.
