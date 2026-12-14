---
name: harbor-evaluation
description: Design and qualify Harbor tasks, run SwarmBeat scheduling policy comparisons, or review calibration and paired evaluation evidence.
---

# Harbor evaluation

Use the [runner guide](../../../tests/integration/harbor/README.md) for commands and the [study design](../../../docs/specs/scheduling-policy-evaluation.md) for comparison rules. Default to offline work. Use paid inference only when the user authorizes it. Honor the manifest cap and any lower user limit.

## Qualify the tasks

1. Give each [Track A task](../../../tests/fixtures/harbor/tasks/dev) an independently checkable deliverable. Specify available offline tools and allowed files. Leave the scheduling choice to the model. Keep answers and hidden checks outside the agent workspace. Verify oracle, no-op and single-omission rewards (1, 0, 0) and the missed check ID.
2. Freeze the baseline, candidate, packed archive, configuration, DSH host, model, sampling, timeouts and budget. Vary only approved wording. Use disposable Full Access containers, synthetic inputs and a fresh profile per trial. Keep `DEEPSEEK_API_KEY` on the controller and raw evidence private under `.scratch/harbor/`.
3. Script identical starting files, ended turns, facts, board and worker states without live inference. Apply each arm at activation for pre-`/beat` history and from startup for post-`/beat` history. Replay both plans. Verify activation, permissions, fork boundaries and matched requests. Confirm the bounded live smoke before paid screening.
4. Calibrate each task on the shipped baseline. Calibration binds the frozen pilot plan, including the `handoff` wording, even on resume. Stop at the first valid pass and valid failure or eight attempts. A verified paid timeout consumes a slot without supplying a verdict. Require every task to be ready.
5. For a ceiling, add interacting requirements or evidence across files. For a floor, check solvability, tooling and ambiguous instructions. Replace or revise the task and update its digest. Any pilot plan change requires fresh replay and calibration within the remaining budget.

## Interpret the pilot

Keep the candidate fixed across three alternating pairs per task. Count correct direct deliveries and valid `stalled_without_done` passes. Require worker participation only in explicit delegation probes. Report acceptance, measured participation and completion separately. Retain invalid, missing and timed-out trials. Compare paired outcomes and missed checks per task before time and cost. Check for a shared cause across misses and label offline sensitivity analyses separately, since missed checks alone cannot establish context loss.

Recheck each new critical miss in an independent matched pair within authorization. A repeated miss while the baseline passes blocks adoption. Keep the shipped policy on inconclusive evidence. Development screening cannot establish release readiness. Follow [ADR-0018](../../../docs/adr/0018-harbor-evaluation-architecture-and-adoption-gates.md) for frozen held-out, external and packed-source verification.

## Diagnose timeouts on large tasks

Preserve the original plan, runs and scores, including timeouts. Select only a few original pairs where at least one arm timed out. Freeze their pair IDs and a modestly longer trial deadline (for example, 900 s after 600 s) in a separate diagnostic plan. Keep the same tasks, locks and all other trial settings. Repeat preflight and scripted replay in a fresh directory. Deduct spend and outstanding reservations across prior ledgers from the authorized cap.

Run one matched pair per selected case, with both arms in their original order and a fresh profile per trial. Report these results separately. Independent generations cannot isolate the effect of extra time or replace pilot scores. A new formal pilot at the longer deadline requires fresh replay and full baseline calibration.
