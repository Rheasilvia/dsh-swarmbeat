# 0039. Reserve role capacity and bind review to a current submission

**Status** Accepted 2026-12-28

## Context

A member limit, unfinished ownership and mandatory independent acceptance can prevent each other from making progress. Task labels also diverged from the underlying submissions. An empty review could prevent retirement while a waiting task could hide a pending decision. The [failure cases and test matrix](../specs/independent-review.md) describe both incidents.

## Decision

The Coordinator chooses the plan, identities and timing. Host admission preserves the ability to fill the Worker and Verifier roles for unresolved independent work this round. Use the existing roster and short-lived spawn reservations with their resolved public roles. Count all occupied seats and allow multiple tasks to reuse one pair. Late declarations remain binding. When blocked, identify the missing capacity and handoff obligations. The Coordinator can consolidate work, retire a member safely and add the missing role with existing operations.

The task store owns durable state. Derive current review from the assignment, author, criteria, submission and verdict. Use that decision across task reads, guidance, retirement, admission and closure. Runtime eligibility remains a Host check. Only an owner submission with a bound Verifier enters independent review. Assignment changes invalidate the active submission. Preserve the existing assignment version for both decisions and delivery, including an A to B to A reassignment. Keep historical evidence and recheck Stage identity at acceptance and close.

This refines [ADR-0032](0032-plan-c-reliability-tasks-and-explicit-roles.md). Keep [explicit delivery](0036-explicit-board-delivery.md), [workspace handoff](0037-private-workspace-ownership.md) and [context limits](0038-model-context-budget.md). No new storage format, external scheduler, tool parameter or recurring instruction is required.

## Consequences

A two-seat independent round permits one implementing Worker. Ordinary rounds retain both seats. Fixed reservations would constrain ordinary work. A separate pool could exceed the user's limit. Retirement with unresolved authorship complicates rework and private root ownership. Automatic reassignment would commit the Coordinator to a choice of model, permissions and handoff.

Changing only the Verifier still requires resubmission. A separate evidence version could save that work at the cost of new migration, authorization and retry rules. Preserve the single version until measured rework warrants that complexity. Old contradictory records can be projected safely in memory while preserving the original event history.
