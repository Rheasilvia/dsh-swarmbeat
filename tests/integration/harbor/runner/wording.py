import json
from collections import Counter
from copy import deepcopy
from hashlib import sha256

from .plan import fingerprint
from .schema import Prompt


def tool_descriptions(request: dict, edits: list[dict]) -> dict:
    tools = request.get("tools", [])
    rules = Prompt(tools=edits).tools
    if not tools or not rules:
        return request
    by_name = {rule.name: rule for rule in rules}
    names = Counter(tool["function"]["name"] for tool in tools)
    if len(by_name) != len(rules) or any(names[name] > 1 for name in by_name):
        raise ValueError("Ambiguous tool description")

    def updated(tool):
        function = tool["function"]
        edit = by_name.get(function["name"])
        if not edit:
            return tool
        if function.get("description") != edit.before:
            raise ValueError("Unexpected source tool description")
        return {**tool, "function": {**function, "description": edit.after}}

    return {**request, "tools": [updated(tool) for tool in tools]}


def provider_adapter(app, prompt: dict):
    from starlette.requests import Request
    from starlette.responses import PlainTextResponse

    async def intercept(scope, receive, send):
        if scope["type"] != "http" or scope["path"] != "/v1/chat/completions":
            return await app(scope, receive, send)
        try:
            request = await Request(scope, receive).json()
            content = json.dumps(tool_descriptions(request, prompt["tools"])).encode()
        except (TypeError, KeyError, ValueError):
            return await PlainTextResponse("Invalid tool descriptions", 400)(
                scope, receive, send
            )
        headers = [(k, v) for k, v in scope["headers"] if k != b"content-length"]
        headers.append((b"content-length", str(len(content)).encode()))
        pending = True

        async def forward():
            nonlocal pending
            if pending:
                pending = False
                return {"type": "http.request", "body": content, "more_body": False}
            return await receive()

        return await app({**scope, "headers": headers}, forward, send)

    return intercept


def digest(text: str) -> str:
    return sha256(text.encode()).hexdigest()


def system_text(message: dict, position: int) -> tuple[str, str]:
    role = message["role"]
    text = message["content"]
    if isinstance(text, list):
        text = "".join(part["text"] for part in text if part["type"] == "text")
    if role in ("system", "developer"):
        return role, text
    prefix, suffix = "<system-reminder>\n", "\n</system-reminder>"
    if (
        role == "user"
        and position
        and text.startswith(prefix)
        and text.endswith(suffix)
    ):
        return "reminder", text[len(prefix) : -len(suffix)].replace(
            "<\\/system-reminder>", "</system-reminder>"
        )
    return "", ""


def source_section(section: str, role: str, prompt: Prompt) -> str:
    ranges = []
    for edit in prompt.edits:
        if edit.role != role:
            continue
        start = section.find(edit.after)
        if start < 0 or start != section.rfind(edit.after):
            raise ValueError("Missing or ambiguous protocol edit")
        ranges.append((start, start + len(edit.after), edit.before))
    last = len(section)
    for start, end, before in sorted(ranges, reverse=True):
        if end > last:
            raise ValueError("Overlapping protocol edits")
        section = section[:start] + before + section[end:]
        last = start
    return section


def validate_wording(receipt: dict, requests: list[dict], prompt: dict) -> list[dict]:
    variant = Prompt.model_validate(prompt)
    calls = list(receipt.get("wording", []))
    if not calls:
        raise ValueError("Missing DSH wording evidence")
    for call in calls:
        if (call["member"] == "coordinator") != (call["role"] == "coordinator"):
            raise ValueError("Wrong member for role")
        if "members" in receipt and call["member"] not in receipt["members"]:
            raise ValueError("Unknown member")
    deliveries = []
    for index, request in enumerate(requests):
        tools = [entry["function"] for entry in request.get("tools", [])]
        names = [tool["name"] for tool in tools]
        if "swarm" not in names:
            continue
        messages = request["messages"]
        for call in calls:
            position = call["position"]
            if not 0 <= position < len(messages) or call["tools"] != names:
                continue
            delivery, system = system_text(messages[position], position)
            if not delivery or digest(system) != call["system_sha256"]:
                continue
            start = call["offset"]
            section = system[start : start + call["count"]]
            if digest(section) != call["sha256"]:
                raise ValueError("Mismatched protocol digest")
            if (
                digest(source_section(section, call["role"], variant))
                != call["source_sha256"]
            ):
                raise ValueError("Unapproved protocol edit")
            provider_only = []
            for edit in variant.tools:
                if edit.name not in names:
                    continue
                if (
                    names.count(edit.name) != 1
                    or tools[names.index(edit.name)].get("description") != edit.after
                ):
                    raise ValueError("Missing or ambiguous tool description")
                provider_only.append(edit.name)
            deliveries.append(
                {
                    **call,
                    "index": index,
                    "delivery": delivery,
                    "provider_only": provider_only,
                    "tools_sha256": fingerprint({"tools": request["tools"]}),
                }
            )
            calls.remove(call)
            break
        else:
            raise ValueError(
                "Provider input does not match DSH system message or tools"
            )
    if calls:
        raise ValueError("Unmatched DSH requests")
    return deliveries


def normalize_fixture(messages: list[dict]):
    ids = {}
    for message in messages:
        for tool in message.get("tool_calls", []):
            tool["id"] = ids.setdefault(tool["id"], len(ids))
        if message["role"] != "tool":
            continue
        if "tool_call_id" in message:
            message["tool_call_id"] = ids[message["tool_call_id"]]
        text = message.get("content")
        if not isinstance(text, str) or not text.startswith("{"):
            continue
        try:
            result = json.loads(text)
        except ValueError:
            continue
        for record in result.get("messages", []):
            if "seq" in record and "time" in record:
                record["time"] = "<board-time>"
        for member in result.get("members", []):
            if "conversation_id" in member:
                member["conversation_id"] = member["name"]
        message["content"] = result


def replay_signature(receipt: dict, requests: list[dict], prompt: dict) -> dict:
    variant = Prompt.model_validate(prompt)
    deliveries = validate_wording(receipt, requests, prompt)
    if any(
        not any(c["role"] == edit.role for c in deliveries) for edit in variant.edits
    ):
        raise ValueError("Scripted preflight has an unobserved role")
    if any(
        not any(edit.name in c["provider_only"] for c in deliveries)
        for edit in variant.tools
    ):
        raise ValueError("Scripted preflight has an unobserved tool")
    by_index = {call["index"]: call for call in deliveries}
    traces = {}
    for index, request in enumerate(deepcopy(requests)):
        call = by_index.get(index)
        messages = request["messages"]
        if call:
            position = call["position"]
            _, system = system_text(messages[position], position)
            start = call["offset"]
            end = start + call["count"]
            source = source_section(system[start:end], call["role"], variant)
            messages[position]["content"] = system[:start] + source + system[end:]
            for tool in request["tools"]:
                function = tool["function"]
                for edit in variant.tools:
                    if function["name"] == edit.name:
                        function["description"] = edit.before
        normalize_fixture(messages)
        member = call["member"] if call else "<other>"
        traces.setdefault(member, []).append(fingerprint(request))
    return traces
