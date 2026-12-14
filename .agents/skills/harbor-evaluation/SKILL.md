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

Keep the candidate fixed across three alternating pairs per task. Count correct direct deliveries and valid `stalled_without_done` passes. Require worker participation only in explicit delegation probes. Report acceptance, measured participation and completion separately. Retain invalid, missing and timed-out trials. Compare paired outcomes and missed checks per task before time and cost.

Recheck each new critical miss in an independent matched pair within authorization. A repeated miss while the baseline passes blocks adoption. Keep the shipped policy on inconclusive evidence. Development screening cannot establish release readiness. Follow [ADR-0018](../../../docs/adr/0018-harbor-evaluation-architecture-and-adoption-gates.md) for frozen held-out, external and packed-source verification.
