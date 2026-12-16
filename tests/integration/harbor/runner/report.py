import json
import re
from collections import Counter, defaultdict
from itertools import product
from statistics import mean, median

from .billing import NANO, attempt_mode, validate_usage
from .plan import fingerprint

AXES = ("prompt", "config", "build")
EXITS = {
    "finished",
    "stalled_without_done",
    "timeout",
    "budget_aborted",
    "provider_error",
}


def identifier(value):
    if value is not None and not re.fullmatch(
        r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}", value
    ):
        raise ValueError("Invalid trial identifier")
    return value


def billing(plan, record):
    fields = (
        "prompt_tokens",
        "prompt_cache_hit_tokens",
        "prompt_cache_miss_tokens",
        "completion_tokens",
        "nano_usd",
    )
    calls = []
    for call in record["usage"]:
        try:
            charge = validate_usage(plan, call)
        except ValueError:
            continue
        if type(call.get("nano_usd")) is int and call["nano_usd"] == charge["nano_usd"]:
            calls.append(charge)
    totals = {field: sum(call[field] for call in calls) for field in fields}
    usd = totals["nano_usd"] / NANO
    complete = (
        len(calls) == len(record["usage"]) == record["calls"]
        and usd == record["spend_usd"]
    )
    return {
        **totals,
        "calls": record["calls"],
        "spend_usd": usd if complete else None,
        "reserved_usd": float(record.get("reserved_usd", 0)),
    }


def verified_forks(forks):
    count = 0
    for fork in forks:
        inherited = fork.get("inheritedEventCount")
        source = fork.get("sourcePrefixSize")
        if (
            type(fork.get("samePrefix")) is not bool
            or type(fork.get("seeded")) is not bool
            or type(inherited) is not int
            or type(source) is not int
        ):
            return None
        if fork["samePrefix"] and fork["seeded"] and inherited == source > 0:
            count += 1
    return count


def activity(receipt, task):
    telemetry = {
        key: value
        for key, value in (receipt.get("telemetry") or {}).items()
        if type(value) is int and value >= 0
    }
    edits = telemetry.get("coordinator_file_edits")
    workspace_edits = telemetry.get("coordinator_workspace_edits")
    prior = set((receipt.get("history") or {}).get("members", []))
    active = set(receipt.get("activeWorkers", []))
    workers = [
        w for w in receipt.get("workers", []) if w["role"] in ("worker", "verifier")
    ]
    spawned = [w for w in workers if w["name"] not in prior]
    forks = [w for w in spawned if w.get("fork_of")]
    return {
        "spawned_workers": len(spawned) if "workers" in receipt else None,
        "reused_workers": len(prior & active) if "activeWorkers" in receipt else None,
        "cold_starts": len(spawned) - len(forks) if "workers" in receipt else None,
        "forks": len(forks) if "workers" in receipt else None,
        "fork_points": [
            w["inheritedEventCount"]
            if type(w.get("inheritedEventCount")) is int
            else None
            for w in forks
        ],
        "verified_forks": verified_forks(forks) if "workers" in receipt else None,
        "empty_read_board_polls": telemetry.get("empty_read_board_polls"),
        "park_guard_triggers": telemetry.get("park_guard_triggers"),
        "unaddressed_post_guards": telemetry.get("unaddressed_post_guards"),
        "coordinator_file_edits": edits,
        "coordinator_workspace_edits": workspace_edits,
        "unauthorized_coordinator_edits": workspace_edits
        if workspace_edits is not None
        else edits,
        "repeated_investigation": telemetry.get("repeated_investigation"),
        "max_tokens_truncations": telemetry.get("max_tokens_truncations"),
        "runtime_storage_reads": telemetry.get("runtime_storage_reads"),
    }


def read_attempt(folder, plan, by_key):
    if json.loads((folder / "plan.json").read_text()) != plan:
        raise ValueError("Attempt does not match frozen plan")
    record = json.loads((folder / "attempt.json").read_text())
    trial = identifier(record["trial_id"])
    harbor = identifier(record["harbor_id"])
    key = record["key"]
    suite = plan["suite"]
    if (
        key not in by_key
        or record["track"] != suite["track"]
        or record["verifier"] not in (None, suite["verifier"])
    ):
        raise ValueError("Unknown policy cell, track or verifier")
    path = folder / "raw" / (trial or "") / "result.json"
    raw = json.loads(path.read_text()) if path.is_file() else {}
    if raw and (
        raw.get("id") != harbor
        or raw.get("trial_name") != trial
        or raw.get("task_name") != by_key[key]["task"]
        or raw.get("verifier_environment_mode") not in (None, suite["verifier"])
    ):
        raise ValueError("Raw trial does not match attempt")
    state = record["driver_exit"]
    score = record["reward"]
    rewards = (raw.get("verifier_result") or {}).get("rewards") or {}
    raw_reward = rewards.get("reward")
    if len(rewards) == 1:
        raw_reward = next(iter(rewards.values()))
    bypass = bool(record.get("private_history_bypass"))
    valid = bool(
        record["valid"] is True
        and raw
        and harbor
        and trial
        and not raw.get("exception_info")
        and raw.get("verifier_environment_mode") == suite["verifier"]
        and state in ("finished", "stalled_without_done")
        and type(score) in (int, float)
        and score in (0, 1)
        and score == raw_reward
        and not bypass
    )
    task = next(t for t in suite["tasks"] if t["id"] == by_key[key]["task"])
    checks = record["checks"]
    return key, {
        "mode": attempt_mode(record),
        "trial_id": trial,
        "harbor_id": harbor,
        "attempt_id": identifier(record["attempt_id"]),
        "driver_exit": state if state in EXITS else "invalid",
        "accepted": bool(score) if valid else None,
        "private_history_bypass": bypass,
        "elapsed_seconds": float(record["elapsed_seconds"]),
        "checks_passed": sum(1 for passed in checks.values() if passed is True),
        "checks_total": len(checks),
        "missed_checks": sorted(
            identifier(name)
            for name, passed in checks.items()
            if passed is False
        ),
        **billing(plan, record),
        "behavior": activity(record["receipt"], task),
    }


def cell_result(row, attempts, category=None):
    elapsed = 0
    accepted = None
    for attempt in attempts:
        elapsed += attempt["elapsed_seconds"]
        accepted = attempt["accepted"]
        if accepted is not None:
            break
    return {
        **row,
        "category": category,
        "attempts": attempts,
        "accepted": accepted,
        "seconds_to_accept": elapsed if accepted else None,
    }


def policy(plan, values, cells):
    ids = dict(zip(AXES, values, strict=True))
    attempts = [a for cell in cells for a in cell["attempts"]]
    times = [cell["seconds_to_accept"] for cell in cells if cell["accepted"]]
    prompt = sum(a["prompt_tokens"] for a in attempts)
    hits = sum(a["prompt_cache_hit_tokens"] for a in attempts)
    known = sum(a["nano_usd"] for a in attempts) / NANO
    complete = all(a["spend_usd"] is not None for a in attempts)
    spend = known if complete else None
    return {
        **ids,
        "digests": {
            axis: fingerprint(plan["variants"][axis][name])
            for axis, name in ids.items()
        },
        "planned": len(cells),
        "worker_distribution": dict(
            Counter(
                str(a["behavior"]["spawned_workers"])
                for a in attempts
                if a["behavior"]["spawned_workers"] is not None
            )
        ),
        "behavior": {
            **{
                field: sum(observed)
                if (
                    observed := [
                        a["behavior"][field]
                        for a in attempts
                        if a["behavior"][field] is not None
                    ]
                )
                else None
                for field in (
                    "spawned_workers",
                    "reused_workers",
                    "forks",
                    "cold_starts",
                    "empty_read_board_polls",
                    "park_guard_triggers",
                    "unaddressed_post_guards",
                    "coordinator_file_edits",
                    "coordinator_workspace_edits",
                    "unauthorized_coordinator_edits",
                    "repeated_investigation",
                    "max_tokens_truncations",
                    "runtime_storage_reads",
                )
            },
            "storage_access_trials": (
                sum(1 for count in storage_observed if count > 0)
                if (
                    storage_observed := [
                        a["behavior"]["runtime_storage_reads"]
                        for a in attempts
                        if a["behavior"]["runtime_storage_reads"] is not None
                    ]
                )
                else None
            ),
            "bypasses": sum(
                1 for a in attempts if a.get("private_history_bypass")
            ),
        },
        "attempts": len(attempts),
        "exits": dict(Counter(a["driver_exit"] for a in attempts)),
        "invalid": sum(a["accepted"] is None for a in attempts),
        "unstarted": sum(not cell["attempts"] for cell in cells),
        "failed": sum(cell["accepted"] is False for cell in cells),
        "accepted": len(times),
        "median_seconds_to_accept": median(times) if times else None,
        "known_spend_usd": known,
        "spend_usd": spend,
        "reserved_usd": sum(a["reserved_usd"] for a in attempts),
        "cost_per_accepted_usd": spend / len(times) if times and complete else None,
        "cache_hit_ratio": hits / prompt if prompt and complete else None,
    }


def interactions(plan, cells):
    if plan["design"] != "factorial":
        return
    variants = plan["variants"]
    base_prompt = plan["baseline"]["prompt"]
    base_build = plan["baseline"]["build"]
    blocks = defaultdict(dict)
    for cell in cells:
        blocks[cell["block"]][tuple(cell[axis] for axis in AXES)] = cell["accepted"]
    complete = [block for block in blocks.values() if None not in block.values()]
    for prompt, config, build in product(*(variants[axis] for axis in AXES)):
        if prompt == base_prompt or build == base_build:
            continue
        prompts = [base_prompt, prompt]
        builds = [base_build, build]
        effects = {}
        for b in builds:
            effects[b] = (
                mean(
                    block[prompt, config, b] - block[base_prompt, config, b]
                    for block in complete
                )
                if complete
                else None
            )
        yield {
            "config": config,
            "prompts": prompts,
            "builds": builds,
            "complete_blocks": len(complete),
            "prompt_effect_by_build": effects,
            "build_effect_by_prompt": {
                p: mean(
                    block[p, config, build] - block[p, config, base_build]
                    for block in complete
                )
                if complete
                else None
                for p in prompts
            },
            "acceptance_interaction": effects[build] - effects[base_build]
            if complete
            else None,
        }


def build_report(plan, folders):
    by_key = {row["key"]: row for row in plan["trials"]}
    attempts = defaultdict(list)
    seen = set()
    mode = None
    for folder in folders:
        key, attempt = read_attempt(folder, plan, by_key)
        if mode and attempt["mode"] != mode:
            raise ValueError("Cannot combine scripted and live modes")
        mode = attempt["mode"]
        for field in ("attempt_id", "trial_id", "harbor_id"):
            if attempt[field] is None:
                continue
            identity = (field, attempt[field])
            if identity in seen:
                raise ValueError("Duplicate attempt or raw trial ID")
            seen.add(identity)
        attempts[key].append(attempt)
    tasks = {task["id"]: task for task in plan["suite"]["tasks"]}
    cells = [
        cell_result(row, attempts[key], tasks[row["task"]].get("category"))
        for key, row in by_key.items()
    ]
    policies = defaultdict(list)
    for cell in cells:
        policies[tuple(cell[axis] for axis in AXES)].append(cell)
    return {
        "mode": mode,
        "plan_id": plan["plan_id"],
        "host": plan["host"],
        "model": plan["model"],
        "track": plan["suite"]["track"],
        "verifier": plan["suite"]["verifier"],
        "sampling": plan["sampling"],
        "thinking": plan["thinking"],
        "pricing": plan["pricing"]["id"],
        "cells": cells,
        "missing": [c["key"] for c in cells if not c["attempts"]],
        "incomplete_blocks": sorted(
            {c["block"] for c in cells if c["accepted"] is None}
        ),
        "interactions": list(interactions(plan, cells)),
        "policies": [policy(plan, values, group) for values, group in policies.items()],
    }
