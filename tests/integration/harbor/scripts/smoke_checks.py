from decimal import Decimal
from math import ceil


def reconcile(plan, attempt, requests):
    usage = attempt["usage"]
    if (
        not requests
        or len(requests) != attempt["calls"]
        or len(requests) != len(usage)
        or attempt["reserved_usd"] != 0
    ):
        raise ValueError("Incomplete streaming evidence")
    if plan["thinking"] and not any(
        message.get("reasoning_content") and message.get("tool_calls")
        for request in requests
        for message in request["messages"]
        if message["role"] == "assistant"
    ):
        raise ValueError("Missing reasoning_content after tool use")
    rates = plan["pricing"]["usd_per_million"]
    total = 0
    for request, bill in zip(requests, usage, strict=True):
        if (
            request["model"] != plan["model"]
            or request["stream"] is not True
            or request["stream_options"] != {"include_usage": True}
            or request["thinking"]
            != {"type": "enabled" if plan["thinking"] else "disabled"}
            or request["max_tokens"] != plan["sampling"]["max_tokens"]
            or not bill
        ):
            raise ValueError("Missing streaming request or usage")
        counts = {
            "cache_hit": bill["prompt_cache_hit_tokens"],
            "cache_miss": bill["prompt_cache_miss_tokens"],
            "completion": bill["completion_tokens"],
        }
        if (
            not all(type(value) is int and value >= 0 for value in counts.values())
            or counts["cache_hit"] + counts["cache_miss"] != bill["prompt_tokens"]
            or sum(counts.values()) != bill["total_tokens"]
            or counts["completion"] > request["max_tokens"]
            or bill["prompt_tokens"] > plan["pricing"]["context_tokens"]
        ):
            raise ValueError("Inconsistent token totals")
        charge = ceil(
            sum(Decimal(str(rates[key])) * n for key, n in counts.items()) * 1000
        )
        if charge != bill["nano_usd"]:
            raise ValueError("DeepSeek cache charge mismatch")
        total += charge
    if total <= 0 or Decimal(str(attempt["spend_usd"])) * 1_000_000_000 != total:
        raise ValueError("DeepSeek trial cost mismatch")
    return total


def check_outcome(suite, attempt):
    from study.assessment import assess

    delegated = suite in {"fork-smoke", "delegation"}
    outcome = assess(attempt, require_delegation=delegated)
    if (
        not outcome["task_accepted"]
        or attempt["verifier"] != "separate"
        or not attempt["checks"]
        or not all(attempt["checks"].values())
    ):
        raise ValueError("Missing separate verifier acceptance")
    if delegated and (
        not outcome["passed"]
        or not outcome["finished"]
        or attempt["receipt"]["telemetry"]["coordinator_file_edits"] != 0
    ):
        raise ValueError("Missing successful delegation")
    return outcome


def resolved_tools(transcripts):
    import json

    for messages in transcripts:
        results = {
            m["tool_call_id"]: m["content"] for m in messages if m["role"] == "tool"
        }
        for message in messages:
            for call in message.get("tool_calls", []):
                if call["id"] not in results:
                    continue
                tool = call["function"]
                if tool["name"] not in {
                    "swarm",
                    "post_message",
                    "write",
                    "edit",
                    "apply_patch",
                    "bash",
                }:
                    continue
                args = json.loads(tool["arguments"])
                if tool["name"] in {"swarm", "post_message"}:
                    result = json.loads(results[call["id"]])
                    if result.get("ok") is not True:
                        continue
                yield tool["name"], args


def check_fork(attempt, requests, prior):
    from runner.fork_control import require_control
    from runner.provider import user_messages

    receipt = attempt["receipt"]
    (child,) = receipt["workers"]
    if (
        receipt["maxLiveWorkers"] != 1
        or receipt["activeWorkers"] != ["reviewer"]
        or child["role"] != "worker"
        or child["name"] != "reviewer"
    ):
        raise ValueError("Expected exactly one reviewer worker")

    def transcripts(member):
        return [
            requests[call["index"]]["messages"]
            for call in attempt["wording"]
            if call["member"] == member
        ]

    requested = next(
        (
            args.get("fork")
            for tool, args in resolved_tools(transcripts("coordinator"))
            if tool == "swarm"
            and args.get("action") == "add"
            and args.get("name") == "reviewer"
        ),
        None,
    )
    worker = transcripts("reviewer")
    if not worker:
        raise ValueError("Missing worker provider input")
    users = user_messages(worker[0])
    require_control(
        "fork",
        {
            **child,
            "requested": requested,
            "reported": child["fork_of"],
            "rejected": requested is None,
            "notice": any("<fork_notice>" in text for text in users),
            "marker": users.count(prior) == 1,
        },
    )
    work = list(resolved_tools(worker))
    if not any(
        name in {"write", "edit", "apply_patch", "bash"} for name, _ in work
    ) or not any(
        name == "post_message" and "@coordinator" in args.get("text", "")
        for name, args in work
    ):
        raise ValueError("Missing worker execution or board report")


def check_artifacts(credential, *locations):
    key = credential.strip().encode()
    for root in locations:
        for path in root.rglob("*") if root.is_dir() else (root,):
            if (
                path.is_symlink()
                or key in str(path).encode()
                or (path.is_file() and key in path.read_bytes())
            ):
                raise ValueError("Unsafe artifact or leaked controller credential")


def check_delivery(wording, replay):
    def signature(call):
        return call["role"], call["source_sha256"], call["sha256"], call["tools_sha256"]

    expected = {signature(call) for call in replay}
    if {call["role"] for call in wording} != {"coordinator", "worker"} or any(
        call["sha256"] == call["source_sha256"]
        or call["provider_only"] != ["swarm"]
        or signature(call) not in expected
        for call in wording
    ):
        raise ValueError("Protocol or tool delivery differs from qualified replay")


def check_isolation(requests):
    import json

    for request in requests:
        messages = json.dumps(request["messages"])
        if any(
            field in messages
            for field in (
                "driver.yml",
                "installedHost",
                "DEEPSEEK_API_KEY",
                "local-driver",
                "/tmp/receipt.json",
            )
        ):
            raise ValueError("Private driver configuration visible to the model")
