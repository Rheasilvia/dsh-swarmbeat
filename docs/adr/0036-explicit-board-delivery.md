# 0036. Resolve board recipients once and recheck each wake

**Status** Accepted 2026-12-28

## Context

Extracting addresses from prose allowed a status report to restore five stopped members. Even a prefix grammar consumes an address at the start of a quoted assignment. An independent turn-end path and a delayed timer could both launch work based on unrelated visible posts. A single writer orders updates but cannot infer who should receive a report.

## Decision

The existing post tool requires explicit selectors. Board resolves them during serialized append and saves the selectors, exact recipients and authority with the post. Commands derive internal dispatch from the validated actor and assignment. Keep read receipts, notification admission and dispatch attempts distinct. Use the stored result for queries, replay, retry and park guards. Empty recipients are final. A normalized selector set participates in the request identity.

Wake rechecks pending triggers against current lifecycle, assignment, round, handoff and per-post read state before dispatch and after asynchronous restoration. Preserve each coalesced trigger. A context-only post never replaces an expired trigger. Separate explicit subscriptions and control events from ordinary addressed delivery. A denied recovery cannot turn into deferred work. A manual pause suspends delivery. Only an explicit coordinator resume may include corrections received while paused, after checking stop confirmation and the current assignment. The host still owns session admission and cancellation.

Write a wake attempt ID to the existing receipt log before handing the message to DSH. On restart, a matching request may retry an eligible queued wake that never left its timer. A recorded admission or read prevents another delivery. An attempt without a confirmed outcome is visible as unconfirmed and needs session review. Never infer success or retry automatically across this gap. The Board and DSH do not share a transaction.

Use Board format 3 with a legacy sequence boundary. Read historical rows using their recorded recipients where available. Without recipient evidence, historical text can help display and search but cannot create new work. For a current post, the stored route still identifies recipients when the receipt log is missing. Report the delivery outcome as unknown unless the route itself records suppression. Do not re-run old requests or expand old broadcasts against today's roster. The first writable mount upgrades under the existing lease and backup protocol. A new row without a valid route fails closed on that board. Read-only access, installation and host upgrades alone perform no conversion. Keep the existing file log as the authority. SQLite components are unchanged.

## Consequences

Old scripts must supply `to` for new messages. Committed legacy requests remain replayable. Direct collaboration stays available without requiring a task for every exchange. A strict task-only queue would add another source of truth and exclude informal assistance. The plugin cannot infer an unstated intent to forbid further delegation. Earlier readers must not write the new format. Preserve subsequent work separately before considering rollback.

See [the contract and test matrix](../specs/delivery-and-workspaces.md).
