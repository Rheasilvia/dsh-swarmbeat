def assess(trial: dict, *, require_delegation: bool = False) -> dict:
    receipt = trial.get("receipt") or {}
    members = receipt.get("members") or []
    participants = receipt.get("activeWorkers") or []
    delegated = any(
        worker.get("role") in {"worker", "verifier"}
        and worker.get("name") in members
        and worker["name"] in participants
        for worker in receipt.get("workers") or []
    )
    state = trial.get("driver_exit")
    finished = state == "finished"
    score = trial.get("reward")
    valid = (
        trial.get("valid") is True
        and state in {"finished", "stalled_without_done"}
        and type(score) in (int, float)
        and score in (0, 1)
        and "coordinator" in members
    )
    accepted = score == 1 if valid else None
    return {
        "task_accepted": accepted,
        "delegated": delegated if members else None,
        "finished": finished,
        "driver_exit": state,
        "passed": accepted and (not require_delegation or delegated),
    }
