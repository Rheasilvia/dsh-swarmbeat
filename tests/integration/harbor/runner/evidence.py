def validate_evidence(
    raw: dict,
    receipt: dict,
    config: dict,
    host: str,
    verifier: str,
    children: set[str],
) -> list[str]:
    errors = []
    for key in ("commandRuns", "commandResults", "deliveries"):
        if type(receipt.get(key)) is not int or receipt[key] != 1:
            errors.append(f"Missing or duplicate /beat activation: {key}")
    if receipt.get("installedHost") != config["installedHost"]:
        errors.append("Installed host digest mismatch")
    members = receipt.get("members")
    if (
        not isinstance(members, list)
        or not all(isinstance(member, str) and member for member in members)
        or len(set(members)) != len(members)
        or not {"coordinator", *children}.issubset(members)
        or receipt.get("permissions")
        != {
            "preset": "danger-full-access",
            "sandbox": "danger-full-access",
            "approval": "never",
            "members": members,
        }
    ):
        errors.append("Missing DSH Full Access evidence")
    if raw.get("exception_info") is not None:
        errors.append("Harbor trial exception")
    if (raw.get("agent_info") or {}).get("version") != host:
        errors.append("Missing pinned DSH version")
    if raw.get("verifier_environment_mode") != verifier:
        errors.append("Verifier isolation mismatch")
    if (
        type(receipt.get("maxLiveWorkers")) is not int
        or receipt["maxLiveWorkers"] != config["maxLiveWorkers"]
    ):
        errors.append("Effective worker cap mismatch")
    exit = receipt.get("exit")
    if exit not in ("finished", "stalled_without_done") or receipt.get(
        "finished"
    ) is not (exit == "finished"):
        errors.append("Incomplete or inconsistent driver exit")
    return errors
