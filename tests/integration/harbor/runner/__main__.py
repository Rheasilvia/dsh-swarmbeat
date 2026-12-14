import argparse
import json
from pathlib import Path

from pydantic import ValidationError

from .plan import freeze_plan


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m runner")
    commands = parser.add_subparsers(required=True)
    plan = commands.add_parser("plan", help="Preview and freeze an offline schedule")
    plan.add_argument("manifest", type=Path)
    plan.add_argument("--output", type=Path)
    args = parser.parse_args()
    try:
        frozen = json.dumps(freeze_plan(args.manifest), indent=2, sort_keys=True)
    except ValidationError as error:
        details = error.errors(include_input=False)[0]
        key = ".".join(map(str, details["loc"]))
        parser.error(f"{key}: {details['msg']}")
    except (ValueError, OSError) as error:
        parser.error(str(error))
    if args.output:
        args.output.write_text(frozen + "\n", encoding="utf-8")
    print(frozen)


if __name__ == "__main__":
    main()
