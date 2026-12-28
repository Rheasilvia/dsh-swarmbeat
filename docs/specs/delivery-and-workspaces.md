# Explicit delivery and private workspaces

Accepted 2026-12-28. Applies to both admitted DSH generations in the same SwarmBeat bundle. See [delivery](../adr/0036-explicit-board-delivery.md), [workspace ownership](../adr/0037-private-workspace-ownership.md), [storage](../adr/0034-swarmbeat-storage-migration.md), [model context](../adr/0038-model-context-budget.md) and [host admission](../adr/0033-dsh-host-admission-and-adapters.md).

## Incident and scope

In a reopened Desktop session the coordinator requested a status check from one lead. The lead's report named five stopped members. All five resumed. A sixth unnecessary turn started at turn end with only other people's messages pending. The lead's own unread request correctly prevented parking. Preserve that guard and the full-text read requirement for truncated messages.

Separate reproduction on v0.3.3 found two higher priority risks. A multi-root fork named `heir` could clear the independent member `heir-2`'s directory, in either creation order. Two files in different roots could share one Stage identity and serve the wrong bytes. There is no evidence of file loss in the recorded Desktop session.

## Delivery contract

| Operation                                                            | Effect                                                                                                                                                                             |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `post_message({to:["@coordinator"],text:"Checked @dev and @dev-2"})` | Only the coordinator is addressed. Quoted names, code and prose never add recipients.                                                                                              |
| `to:[]`                                                              | Publish to the board. Explicit board subscriptions still apply.                                                                                                                    |
| `to:["@dev"]`                                                        | Exact member. `dev-2` is independent.                                                                                                                                              |
| `to:["group:dev"]`, `["@#review"]`, `["@all"]`                       | Expand once against the roster at commit. A later joiner has no historical delivery.                                                                                               |
| Omitted `to`, invalid selector or unknown destination                | Give a correctable error before appending. Replay matching previously committed requests, including old requests without `to`. Changing recipients under one request ID conflicts. |
| Add, assignment with brief, system event                             | Host supplies the authorized recipient list from the operation. Embedded mentions have no effect. Publishing task metadata alone never starts a worker.                            |
| Finish                                                               | The coordinator submits an unaddressed `[done]` with `to:[]`. Retain outstanding review and lifecycle checks.                                                                      |

A working member receives its own pending messages in the running turn. A waiting member or an ordinary worker ending a turn needs an unread trigger addressed to it, unless it explicitly subscribed to all activity. The [Monitor](monitor-decisions.md) always waits for addressed posts or a Host Tick. Preserve the coordinator's first-turn protection, Narrator settlement and quota events. Visible context can travel with a valid trigger. It cannot start a turn on its own.

Only an exact coordinator request, a single-recipient request from a current collaborator or a valid single-target monitor alert may restore a stopped member. A collaborator is a direct parent or child added this round, or the owner and reviewer of a current open assignment. Reopening starts a new round. Restart preserves it. Broadcasts never restore stopped members. Denied requests never become later triggers. Manual pause blocks automatic delivery. An explicit resume after stop confirmation includes the remaining unread corrections, even across restart. It skips quoted names, unrelated recipients and previously admitted or read notices. Retirement, kill and finish retain their protections.

Only retry a pending wake on an identical request when the durable record shows that handoff has not started. On restart, an unconfirmed attempt stays visible for review. Check the original member's session before issuing a fresh request. A missing receipt cannot erase a stored audience or turn legacy prose into a wake trigger. Exact reads remain recorded independently of the cursor.

## Model context

Keep the new inputs in the tool schema and validate them in the host. The role skill can describe occasional workflows. Do not copy argument examples into recurring system text. Measure all public roles and variants, including the fallback with skill lookup disabled. Verify the provider request on both Desktop lines.

## Workspace contract

- `inherit` uses the original directory under existing DSH authorization. `share` creates a private copy from an explicit, nonempty `paths` array of relative inputs. `["."]` opts into the whole eligible tree. Walk only selected inputs, report exclusions and fail on unsafe or missing required inputs. Exclude administrative files, dependencies, plugin data and sensitive defaults recursively. Reject unsupported links and special files. An incomplete input cannot support a completeness claim.
- `branch` must create a real detached Git worktree. On failure explain the cause and keep the caller's isolation requirement. An implicit fork copies the source's actual private roots, including changes awaiting handoff and Git index state. Forking history does not reconstruct a past filesystem.
- Each private root has an exclusive identity independent of display names, spelling and creation order. Allocate every root before publishing a member. Roll back only allocations proven to belong to the failed attempt. Revalidate root ownership, local execution and write bounds on restoration. Keep old copies in place.
- Stage publication, discovery, watching, evidence and HTTP delivery identify the same root and relative path. Reject ambiguity. Never serve an unrelated same-name file after release. A verified handoff may supply a live preview. Preserve historical evidence when live content is unavailable.
- Compare each copy with its original baseline and final destination, including deletions, new paths and permissions. A root-only change does not block retirement. Missing, changed-during-check or unverifiable state blocks retirement. Keep Git checks for pending changes, commits and stashes.
- Kill ends participation immediately. Release requires proof of stopped execution, exclusive ownership, completed handoff and no active references. Return retained locations and reasons for manual review. A separate explicit decision is required to discard unresolved work.

## Implementation and acceptance

| Order                | Required regression evidence                                                                                                                                                                                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0, preserve work    | Both `heir` creation orders, pre-existing directories, partial allocation, dirty and uncertain kill, same-path multi-root Stage publication, preview after kill.                                                                                                                                                    |
| P1, wake eligibility | Unaddressed turn end, coalesced timer after read, multiple triggers, exact names, stale handoffs, active worker, per-post reads, truncated guard and subscriptions.                                                                                                                                                 |
| P2, protocol         | Report containing five stopped names, frozen broadcasts, assignment text, current-round authorization, denied and allowed restores, idempotent retries, view parity and old board upgrade.                                                                                                                          |
| P3, bounded copies   | Non-Git branch failure, scoped inputs, excluded subtrees, private fork fidelity, deletion-only and root-only changes, lost copies, handoff and cleanup.                                                                                                                                                             |
| Candidate            | Run the repository checks. Package once. In isolated macOS Desktop profiles run actual LLM requests with DSH 0.3 and 0.4 and reopen across upgrade. Match request history, session turn boundaries, delivery receipts, full reads and file contents. Report scripted tests and unexercised environments separately. |

Only SwarmBeat changes. Keep the established Cordis providers, command names, local execution restrictions and SQLite component versions. No host source modification, automatic downgrade, or concurrent use of a board by two host generations.
