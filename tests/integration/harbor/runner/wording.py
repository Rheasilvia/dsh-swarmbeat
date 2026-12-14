import json
from collections import Counter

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


def validate_wording(receipt: dict, requests: list[dict], prompt: dict) -> list[dict]:
    calls = list(receipt.get("wording", []))
    if not calls:
        raise ValueError("Missing DSH wording evidence")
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
            deliveries.append(
                {
                    **call,
                    "index": index,
                    "delivery": delivery,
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
