import argparse
import json
from pathlib import Path

from pydantic import ValidationError

from .plan import freeze_plan


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m runner")
    commands = parser.add_subparsers(dest="command", required=True)
    plan = commands.add_parser("plan", help="Preview and freeze an offline schedule")
    plan.add_argument("manifest", type=Path)
    plan.add_argument("--output", type=Path)
    trial = commands.add_parser(
        "trial", help="Run one Docker trial (scripted by default)"
    )
    trial.add_argument("manifest", type=Path)
    trial.add_argument("--index", type=int, default=0)
    trial.add_argument("--archive", type=Path, required=True)
    trial.add_argument("--output", type=Path, required=True)
    mode = trial.add_mutually_exclusive_group()
    mode.add_argument("--script", type=Path)
    mode.add_argument("--live", action="store_true")
    trial.add_argument(
        "--ledger", type=Path, help="Shared SQLite budget ledger for live trials"
    )
    trial.add_argument(
        "--max-usd", type=float, help="Additional ledger-wide spending ceiling"
    )
    report = commands.add_parser(
        "report", help="Summarize attempts for one frozen schedule"
    )
    report.add_argument("manifest", type=Path)
    report.add_argument(
        "attempts", type=Path, nargs="*", help="Attempt directories in run order"
    )
    report.add_argument("--output", type=Path)
    args = parser.parse_args()
    try:
        resolved = freeze_plan(args.manifest)
        if args.command == "trial":
            from .trial import run_trial

            result = run_trial(
                resolved,
                args.index,
                args.archive,
                args.output,
                args.script,
                live=args.live,
                ledger=args.ledger,
                max_usd=args.max_usd,
            )
            print(json.dumps(result, indent=2, sort_keys=True))
            if not result["valid"]:
                raise SystemExit(1)
            return
        if args.command == "report":
            from .report import build_report

            resolved = build_report(resolved, args.attempts)
        frozen = json.dumps(resolved, indent=2, sort_keys=True)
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
