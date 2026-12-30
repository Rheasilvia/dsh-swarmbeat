# SwarmBeat glossary

Use these terms consistently in design decisions, specifications, code, and tests for the Antigravity Native Swarm protocol and its DeepSeek Harness (DSH) integration.

## Roles and membership

- **Coordinator** — The member in the root session who splits the user's goal into **Slices**, assigns work through **Briefs**, integrates results, and keeps the swarm moving.
- **Worker** — A named member who owns a **Slice**, works in an independent session, and reports progress on the **Board**. Workers may share a workspace or use separate working copies.
- **Verifier** — A **Worker** distinguished by name and assignment who checks the full contract and edge cases independently of the authors.
- **Monitor** — A member who periodically checks the **Board** and **Roster** for an **All-Waiting Stall**, nudges the member who can resolve it, and alerts the **Coordinator**.
- **Narrator** — A read-only observer of the **Board** who maintains the user's overview of progress.
- **Roster** — The record of member identities, the four canonical roles (`coordinator`, `worker`, `monitor`, and `narrator`), lifecycle states, read cursors, and channel subscriptions for one swarm.
- **Public Role / Duty** — The five user-visible identities (`coordinator`, `worker`, `verifier`, `monitor`, `narrator`) mapped onto the four canonical wire roles, with **Verifier** persisted via `duty: "verifier"` and `public_role: "verifier"` in `runtime.json` (`format_version: 2`).
- **Verifier Confinement** — Verification of whether a **Verifier** runs with enforced read-only host isolation (`verified` vs `unverified`); unverified Verifiers lose shell tools and cannot issue formal task approvals.
- **Graceful Retirement** — Clean exit (`retired: true`, `killed: false`) for an idle member with no open turns, pauses, owned tasks, pending reviews, or dirty owned workspaces, releasing quota while reserving the name and preserving history.
- **Monitor Mode** — Board-level stall monitoring policy (`off`, `passive` default at 20 min with zero seats/posts/wakes, or `active` bound to one real **Monitor**).

## Board and channels

- **Board** — The swarm's shared, append-only log of **Briefs**, progress reports, questions, answers, and **Control Records**. Sequence numbers increase with each entry.
- **Board Format** — The representation of a swarm's durable **Board**, **Roster**, and related records. Its version is independent of the **DSH Host** release.
- **Board Migration** — A change to the stored **Board Format** that preserves the swarm's identity, history, and progress.
- **Message** — A **Board** post with text and an explicit recipient list. Text may quote any name without addressing that member.
- **Recipient selector** — A value in `to` naming an exact member, a numbered group, a channel or the swarm. An empty list publishes to the **Board** alone.
- **Delivery route** — The recorded selectors, resolved targets and recovery decisions at commit. A later roster change cannot add recipients to an old post.
- **Current collaborator** — A direct parent or child added this round, or the owner and reviewer on a current open assignment. **Reopen** begins a new round. **Restart Recovery** preserves the round.
- **Home Channel** — A member's default destination channel when posting without naming one: its first active subscribed channel, or `main` when none is active.
- **Control Record** — A **Board** entry that creates or archives a channel or changes subscriptions. It neither increases unread counts nor triggers a **Wakeup Signal**.
- **Head** — The highest sequence number assigned on the **Board**. It provides a reference for cursor lag and unread ranges.
- **Brief** — A public assignment for a **Worker** that defines ownership, constraints, and acceptance criteria. It includes any requirements added or changed during the current **Turn**.
- **Slice** — An independently assignable part of the goal with a defined owner and clear boundaries, such as a file or module.

## Scheduling and lifecycle

- **Park** — Enter an idle wait after checking for unread requests. A parked member consumes no model tokens until a **Wakeup Signal** arrives.
- **Park Guard** — The check that prevents a member from parking or ending a **Turn** with an unread delivery that still requires attention.
- **Deferred Park** — Postponing a **Coordinator**'s explicit wait on a user-initiated **Turn** that has produced no visible reply so the **Coordinator** answers the user before parking at turn end.
- **Wait cursor** (`wait_since`) — The **Board** sequence number at which a member begins waiting for new **Wakeup Signals**.
- **Wakeup Signal** — An event that resumes a parked member, such as an unread addressed message or a visible update covered by a subscription to all activity.
- **Missed-Doorbell Diagnostic** — An explanation of why a message did not wake a parked member, for example when its sequence number precedes the **Wait cursor**.
- **Missed Wakeup** — A failure to deliver a qualifying **Wakeup Signal** because of event ordering or cursor handling.
- **Nudge** — A reminder to a member who has fallen behind on the **Board**. The last reminder sequence prevents repeated reminders for the same backlog.
- **All-Waiting Stall** — A state in which unfinished work cannot progress without intervention because all members responsible for it are waiting.
- **Kill** — Permanently end a member's participation, reserve its name and block external session resume. Release of a private root is a separate safety decision.
- **Revive** — Restore a stopped member through an eligible direct coordinator request, single-target request from a **Current collaborator** or authorized monitor alert. Manual pauses, retirement and kill prevent recovery.
- **Reuse** — Give follow-up work to an existing **Worker** in its current session, preserving its identity and history.
- **Finished** — The state entered when the **Coordinator** posts an unaddressed `[done]` with `to:[]`. Waiting ends, remaining ordinary workers stop, **Coordinator** Swarm tools and protocol prompt sections unload alongside lifted root built-in tool restrictions, and the **Swarm Status Bar** closes.
- **Post-Finish Isolation** — The boundary enforced while a swarm is **Finished** (and permanently for **Killed** members) that blocks external DSH subagent resume via `agent/created`, freezes non-`narrator` lifecycle hooks and mutating tools until **Reopen**, preserves the **Narrator**'s read-only settle window, and projects stale non-auxiliary members as `stopped` without rewriting disk history.
- **Settled Swarm** — A **Finished** swarm whose post-finish **Narrator** settlement has also ended with no working members, so live board updates pause until **Reopen**.
- **Restart Recovery** — Restoring an unfinished swarm in its original root session after the **DSH Host** restarts. The swarm keeps its **Board**, progress, and manual pauses.
- **Reopen** — Starting another round of a **Finished** swarm in the same root session through an explicit **Swarm activation command**. The **Board** continues its sequence with a `[reopened]` separator.

## Workspaces

- **Inherited workspace** (`inherit`) — The original directory with the host's existing permissions.
- **Private root** — An isolated directory identified independently of the member name and path. Each root of a **Fork** has its own identity.
- **Share** (`share`) — A private copy of selected current files. Fresh copies require relative `paths`. Existing private copies keep their original contents and identity.
- **Branch** (`branch`) — A Git worktree. If Git cannot create it, the operation fails without a change of isolation mode.
- **Baseline** — A record of file types, contents and modes used to identify outstanding private changes, including deletions. A **Fork** carries forward unmerged changes.
- **Workspace handoff** — Verification that each change from the baseline reached the destination. Unknown or conflicting state keeps the **Private root** available for review.

## Context handoff

- **Turn** — One cycle of a member receiving input, using tools, and reaching an outcome. A recorded failure or cancellation also ends a turn.
- **Transcript** — The ordered history of a member's conversation, including messages, reasoning records, tool calls, and results across **Turns**.
- **Cold start** (starts fresh) — A new member begins with a **Brief** and no inherited **Transcript**.
- **Fork Point** — The boundary immediately after the most recent **Turn** that ended before the fork request. A source with only metadata or an open first turn has no fork point.
- **Fork** — A new member receives an independent copy of the source member's **Transcript** through the **Fork Point**, inclusive. Later activity in either session stays local to that session.
- **Repaired Fork** — A **Fork** whose inherited **Transcript** needs missing tool outcomes or closing records to make an already ended **Turn** replayable. An open **Turn** remains outside the **Fork Point**.
- **Fork Notice** (`<fork_notice>`) — The boundary declaration injected at a **Fork** that identifies the source session, states that child subagents and background jobs were not inherited, and names the new member's active working directory.
- **Fork Preamble** — The introduction after a **Fork Notice** that identifies the new member, explains whose history it inherited, states whether the source member remains active or has stopped or been killed, and distinguishes prior plans from its own assignment.

## Scheduling and evaluation

- **Scheduling Policy** — The guidance that members use to choose between **Reuse**, a **Cold start**, and a **Fork** when assigning a **Slice**.
- **Prompt Variant** — The selectable coordination posture (`base`, `coordination`, or `sizing`) that governs whether the **Coordinator** delegates every task **Slice** or may handle small, non-splittable work directly.
- **Task Acceptance** — An independent check that the deliverable satisfies the task and every critical constraint. A swarm can be **Finished** and still fail acceptance.
- **Task / Submission / Verdict** — Host-tracked work records (`tasks.json` + checkpointed `events.jsonl`) separating task `owner`, `waiting` input provider, and `reviewer_id`, with immutable **Submissions** and generation-bound **Verdicts**.
- **Delivery Receipt** — Per-recipient outcome (`unknown_target`, `suppressed`, `queued`, `admitted`, `failed`, or `unknown`) and read status attached to a **Board** post without advancing unrelated read cursors.
- **Historical Cut** — A deterministic replay snapshot reconstructed at a specific **Board** sequence (`pre_post`, `post_commit`, or `between_posts`) from checkpointed `events.jsonl`, flagging `historyIncomplete` rather than borrowing live state.

## DeepSeek Harness integration

- **SwarmBeat** — The DeepSeek Harness plugin distributed as [`dsh-swarmbeat`](https://github.com/Rheasilvia/dsh-swarmbeat) that coordinates a swarm and preserves its **Board** across restarts.
- **DSH Host** — The running DeepSeek Harness instance that loads **SwarmBeat** and owns the members' sessions.
- **Execution Host** — The machine on which a member's tools run. A remote **Execution Host** can differ from the machine running the **DSH Host**.
- **Declared Compatibility Range** — The set of **DSH Host** releases that the **Bundle** declares compatible for installation.
- **Runtime Compatibility** — Whether **SwarmBeat** can enable its services for the actual **DSH Host** release. The **Declared Compatibility Range** can be broader.
- **Verified Host Matrix** — The pinned **DSH Host** releases, platforms, and client combinations exercised for a particular **SwarmBeat** candidate.
- **Bundle** — An installable npm package that contributes Cordis configuration to a **Profile** through `dsh.bundle.patch`.
- **Profile** — A runnable set of bundles and local settings under `$DSH_HOME/profiles/<name>`, configured by `dsh.profile.bundles` and `cordis.patch.yml`.
- **Deep Module** — A cohesive module that exposes a small public interface and keeps its internal collaboration private.
- **Seam** — A boundary where an implementation can be replaced without changing its callers.
- **Dynamic Client Plugin** — A browser plugin that declares `dsh.client.platform` as `web` and loads on demand through the host module loader.
- **Slot** — A DSH extension point where a client plugin registers or injects a view.
- **Swarm activation command** — The root-session request to start a swarm or **Reopen** it with `/swarmit`, optionally followed by a goal. See [ADR-0035](docs/adr/0035-swarm-activation-and-session-history.md) for the retirement of the `/beat` alias.
- **Settings Popover** — The transient panel anchored above the composer in a root session where the user views, edits, resets, and saves SwarmBeat's **Profile** configuration, opened by `/swarmit settings` even when activation is disabled.
- **Live-applied setting** — A SwarmBeat **Profile** configuration option whose saved change takes effect on the next matching operation without restarting the plugin or disrupting active swarms (`enabled`, `maxLiveWorkers`, and `defaultWorkspaceMode`).
- **Activation-scoped setting** — A SwarmBeat **Profile** configuration option captured when a swarm is first activated in memory and kept unchanged for already-running or in-memory **Reopen**ed swarms (`dataDir`, `channels`, and **Prompt Variant**).
- **SwarmAgentAdapter** — The **Seam** between swarm orchestration and the runtime that creates and drives member sessions.
- **Session Projection** — A read-only view derived from the recorded events of one **DSH Host** session. A historical projection describes what the session recorded at that time.
- **Read-only connection bridge** (`connection.fetch`) — The authenticated HTTP and server-sent event channel that delivers board queries and live **Multiplexed Board Stream** updates to Web and Desktop clients.
- **Multiplexed Board Stream** — The single origin-wide live event stream on the **Read-only connection bridge** that carries **Board**, **Roster**, and **Swarm Stage** updates for one or more active swarms with resumable per-swarm cursors.
- **Board Wake Notice** — A collapsible notification that delivers board activity within the current conversation group and identifies the **Board** as its source.
- **Swarm Status Bar** — The live display above the composer that shows active members, recent board activity, and a shortcut to the **Board**.
- **Prompt Suggestion** — A predicted follow-up prompt offered as dismissible ghost text in the empty root composer, produced by the **Coordinator** or **Narrator** or derived from recent **Board** activity, that the user can accept into the draft before submitting.
- **Stage Artifact** — A visual, interactive, audiovisual, document, or explicit source-code/diff deliverable produced by a **Worker** — such as an image, animation, 3D scene, audio or video clip, sandboxed HTML canvas, local preview URL, Markdown/PDF/table/JSON/Mermaid document, or explicit code/patch file — surfaced for live inspection during a swarm. Code and diff artifacts are published explicitly and never passively watched.
- **Multi-Directory Environment** — A **DSH Host** 0.4 workspace environment that attaches additional directories beyond the session's primary directory and automatically grants them to `subagent` children at turn start, preventing single-root **Private root** isolation until upstream isolation controls exist.
- **Stage Snapshot Version** — A persisted, monotonically increasing integer carried on each **Swarm Stage** manifest and snapshot that identifies the authoritative order of artifact additions, edits, and removals across HTTP fetches, live streams, and host restarts.
- **Swarm Stage** — The live sandboxed preview surface that renders currently readable on-disk **Stage Artifacts** and live loopback previews in real time, removing entries when their files vanish or their unmerged isolated workspaces are released.
- **Reel** — The bounded highlight showcase of currently active **Stage Artifacts** present on **Swarm Stage** in the Overview view that traces visual and media milestones back to **Board** entries and links into the **Swarm Stage** for the full catalog.
- **Stage Browser** — The searchable, filterable, directory-grouped navigation panel inside **Swarm Stage** for browsing large **Stage Artifact** collections without crowding the tab strip.
- **Derived Overview** — A read-only progress summary computed from the current snapshot and **Board** when no **Narrator** maintains an overview.
- **Command Pill** — A badge on a recognized swarm command that opens the corresponding **Board** for viewing. Following a historical badge never triggers **Reopen**.
- **Graph Replay** — A view of the communication graph at successive **Board** entries, using recorded recipients, broadcasts and board-only posts.
- **Mentions View** — The default mode inside the Graph tab that renders **Graph Replay** as a radial directed topology centered on the **Coordinator**, grouping peers into workstream or channel sectors with draggable pills, outward-bowed peer edges, and hover- or activity-triggered count badges.
- **Hive View** — An alternate mode inside the Graph tab, sharing the **Graph Replay** transport bar with **Mentions View**, that renders a flat-top hexagonal honeycomb with the **Coordinator** at the center and outer tiles grouped by `view.json` workstream, active non-default channel, or individual **Worker**.
- **Role Avatar** — The compact identity icon pairing SwarmBeat's tilted bee mark with a unified bottom-right circular role badge (`coordinator`, `worker`, `verifier`, `monitor`, or `narrator`), accompanied inline by a deterministic member-name color bar across the **Board**, **Members**, **Graph**, and **Overview** views.
- **Wake Coalescing** — Grouping closely spaced requests into one delivery to the **Coordinator** while preserving all unread messages.
- **Silent Checkpoint** — A historical **Worker** progress report marked `[checkpoint]` without `@coordinator`. Current prompts omit routine `[checkpoint]` status posts, while board views continue recognizing historical `[checkpoint]` entries.
- **Board Sync Store** — Per-client, in-memory state for board snapshots, messages, overviews, and tab requests across swarms. The host owns the durable records.
- **UI Preferences Store** — Per-client storage for versioned display preferences such as replay controls, selected tabs, and collapsed views. **Board** and **Roster** data stay outside this store.
- **Billed Input** — Total prompt tokens for a model call or member session, equal to the sum of uncached input, cache-read, and cache-write tokens.
- **Cache Hit Rate** — The share of **Billed Input** served from cache, computed as a token-weighted ratio across aggregated sessions and never rounded up to 100% for a partial hit.
