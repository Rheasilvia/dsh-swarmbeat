import json
from decimal import Decimal
from hashlib import sha256
from itertools import product
from pathlib import Path
from random import Random

import yaml

from .schema import (
    Build,
    Cell,
    Config,
    ExternalSuite,
    LocalSuite,
    Manifest,
    Pricing,
    Prompt,
)


class UniqueLoader(yaml.SafeLoader):
    def construct_mapping(self, node: yaml.MappingNode, deep: bool = False) -> dict:
        mapping = {}
        for key_node, value_node in node.value:
            key = self.construct_object(key_node)
            if not isinstance(key, str):
                raise ValueError("Expected a string key")
            if key in mapping:
                raise ValueError(f"Duplicate key: {key}")
            mapping[key] = self.construct_object(value_node, deep=deep)
        return mapping


def fingerprint(data: dict) -> str:
    return sha256(
        json.dumps(data, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def bounds(selection: Manifest, prices: Pricing, count: int) -> dict:
    rates = prices.usd_per_million
    prompt = (
        Decimal(str(max(rates.cache_hit, rates.cache_miss))) * prices.context_tokens
    )
    completion = Decimal(str(rates.completion)) * selection.sampling.max_tokens
    budget = selection.budget
    return {
        "trials": count,
        "wall_seconds": selection.timeouts.trial_seconds * count,
        "spend_usd": min(budget.total_usd, budget.trial_usd * count),
        "request_usd": float((prompt + completion) / 1_000_000),
    }


def freeze_plan(manifest: Path, *, as_pilot: bool = False) -> dict:
    root = manifest.parent.parent
    digests = {}

    def read_yaml(path: Path) -> dict:
        if not path.is_file() or not path.resolve().is_relative_to(root.resolve()):
            raise ValueError(f"Unknown input: {path.relative_to(root)}")
        content = path.read_bytes()
        digests[path.relative_to(root).as_posix()] = sha256(content).hexdigest()
        try:
            return yaml.load(content, Loader=UniqueLoader)
        except yaml.YAMLError:
            raise ValueError(f"Invalid YAML in {path.name}") from None

    selection = Manifest.model_validate(read_yaml(manifest))
    if as_pilot and selection.design != "paired":
        raise ValueError("Expected a paired pilot")
    if selection.pilot and selection.design != "single":
        raise ValueError("Only a single calibration can reference a pilot")
    if selection.design != "single" and not selection.baseline:
        raise ValueError("Missing baseline for comparison")
    lock = read_yaml(root / "suites" / f"{selection.suite}.yaml")
    schema = (
        ExternalSuite
        if isinstance(lock, dict) and lock.get("track") == "B"
        else LocalSuite
    )
    suite = schema.model_validate(lock)
    if len({task.id for task in suite.tasks}) != len(suite.tasks):
        raise ValueError("Duplicate task IDs in suite")
    prices = Pricing.model_validate(
        read_yaml(root / "variants/pricing" / f"{selection.pricing}.yaml")
    )
    if prices.model != selection.model:
        raise ValueError("Pricing snapshot does not cover selected model")
    schemas = {"prompt": Prompt, "config": Config, "build": Build}
    variants = {}
    if selection.matrix is not None and selection.cells is None:
        matrix = selection.matrix
        axes = matrix.model_dump()
        cells = [
            Cell(prompt=p, config=c, build=b)
            for p, c, b in product(matrix.prompt, matrix.config, matrix.build)
        ]
    elif (
        selection.cells and selection.matrix is None and selection.design != "factorial"
    ):
        cells = selection.cells
        if len({(cell.prompt, cell.config, cell.build) for cell in cells}) != len(
            cells
        ):
            raise ValueError("Duplicate cells")
        axes = {
            axis: list(dict.fromkeys(getattr(cell, axis) for cell in cells))
            for axis in schemas
        }
    else:
        raise ValueError(
            "Select one matrix or explicit cells. Factorial requires a matrix"
        )
    for axis, ids in axes.items():
        if not ids:
            raise ValueError(f"Missing {axis} IDs")
        if len(set(ids)) != len(ids):
            raise ValueError(f"Duplicate {axis} IDs")
        variants[axis] = {}
        for name in ids:
            path = root / "variants" / f"{axis}s" / f"{name}.yaml"
            variant = schemas[axis].model_validate(read_yaml(path))
            if (
                isinstance(variant, Prompt)
                and variant.tools
                and selection.transport != "assembly+provider"
            ):
                raise ValueError("Tool edits require assembly+provider transport")
            variants[axis][name] = variant.model_dump(exclude_none=True)
    if selection.design == "single" and len(cells) != 1:
        raise ValueError("A single design requires exactly one cell")
    if selection.baseline and selection.baseline not in cells:
        raise ValueError("Unknown baseline cell")
    if selection.design != "single" and len(cells) < 2:
        raise ValueError("Comparison requires a candidate and a baseline")
    if selection.order == "alternating" and selection.design != "paired":
        raise ValueError("Only paired designs support alternating order")
    if selection.order is None:
        selection.order = (
            "alternating" if selection.design == "paired" else "randomized-block"
        )
    if (
        selection.design != "single"
        and "total_usd" not in selection.budget.model_fields_set
    ):
        selection.budget.total_usd = 15.0
    inputs = {
        **selection.model_dump(exclude={"pilot"}),
        "suite": {"id": selection.suite, **suite.model_dump()},
        "pricing": {"id": selection.pricing, **prices.model_dump()},
        "variants": variants,
        "digests": digests,
    }
    if selection.pilot:
        pilot = freeze_plan(
            manifest.with_name(f"{selection.pilot}.yaml"), as_pilot=True
        )
        inputs["pilot_plan_id"] = pilot["plan_id"]
    schedule = expand(selection, suite, cells)
    plan_id = fingerprint({**inputs, "schedule": schedule})
    for row in schedule:
        row["block"] = f"{plan_id}/{row['block']}"
        row["key"] = f"{row['block']}/{row['prompt']}/{row['config']}/{row['build']}"
    return {
        **inputs,
        "plan_id": plan_id,
        "trials": schedule,
        "bounds": bounds(selection, prices, len(schedule)),
    }


def expand(
    selection: Manifest, suite: LocalSuite | ExternalSuite, cells: list[Cell]
) -> list[dict]:
    randomizer = Random(selection.seed)
    trials = []
    paired = selection.design == "paired"
    candidates = (
        [cell for cell in cells if cell != selection.baseline] if paired else [None]
    )
    for repeat in range(1, selection.repetitions + 1):
        for index, task in enumerate(suite.tasks):
            for candidate in candidates:
                block = f"{task.id}/{repeat}"
                order = cells.copy()
                if candidate is not None:
                    block += f"/{candidate.prompt}/{candidate.config}/{candidate.build}"
                    order = [selection.baseline, candidate]
                    if selection.order == "alternating" and (index + repeat) % 2 == 0:
                        order.reverse()
                if selection.order == "randomized-block":
                    randomizer.shuffle(order)
                for cell in order:
                    trials.append(
                        {
                            **cell.model_dump(),
                            "task": task.id,
                            "task_sha256": task.sha256,
                            "repetition": repeat,
                            "candidate": candidate.model_dump() if candidate else None,
                            "block": block,
                            "permission_mode": selection.permission_mode,
                        }
                    )
    return trials


def fixture_digest(directory: Path) -> str:
    digest = sha256()
    if not directory.is_dir() or directory.is_symlink():
        raise ValueError("Expected a local fixture directory")
    for entry in sorted(directory.rglob("*"), key=Path.as_posix):
        name = entry.relative_to(directory).as_posix()
        if entry.is_symlink() or "\n" in name or "\r" in name:
            raise ValueError("Unsafe fixture entry")
        if entry.is_file():
            checksum = sha256(entry.read_bytes()).hexdigest()
            digest.update(f"{checksum}  {name}\n".encode())
    return digest.hexdigest()
