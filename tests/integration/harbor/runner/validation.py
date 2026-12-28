import argparse
import json
import re
import tomllib
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
from urllib.request import urlopen

LOCK = json.loads((Path(__file__).resolve().parents[3] / "fixtures/harbor/validation.json").read_bytes())
TASKS = LOCK["tasks"]
DATASET = LOCK["dataset"]
REVISION = LOCK["revision"]


def download(url: str) -> bytes:
    with urlopen(url, timeout=30) as response:
        return response.read()


def prepare(validation_id: str, task: Path) -> str:
    pin = TASKS[validation_id]
    if task.exists():
        raise FileExistsError(task)
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", pin["imageDigest"]):
        raise ValueError(f"Unpinned image for {validation_id}")

    tree = f"https://huggingface.co/api/datasets/{DATASET}/tree/{REVISION}/{validation_id}"
    raw = f"https://huggingface.co/datasets/{DATASET}/raw/{REVISION}/{validation_id}"
    paths = ["instruction.md", "task.toml"]
    for entry in json.loads(download(f"{tree}/tests?recursive=true")):
        if entry["type"] == "file":
            path = Path(entry["path"]).relative_to(validation_id)
            if not path.is_relative_to("tests") or ".." in path.parts:
                raise ValueError(f"Invalid verifier path {path}")
            paths.append(path.as_posix())

    paths.sort()
    with ThreadPoolExecutor(max_workers=4) as pool:
        files = dict(zip(paths, pool.map(download, (f"{raw}/{p}" for p in paths)), strict=True))
    checksums = "".join(f"{sha256(data).hexdigest()}  {p}\n" for p, data in files.items())
    if sha256(checksums.encode()).hexdigest() != pin["treeSha256"]:
        raise ValueError(f"Task checksum mismatch for {validation_id}")
    config = tomllib.loads(files["task.toml"].decode())
    if config["metadata"]["expert_time_estimate_min"] != pin["expertMinutes"]:
        raise ValueError(f"Expert time mismatch for {validation_id}")
    image = config["environment"]["docker_image"]
    if image != pin["dockerImage"]:
        raise ValueError(f"Image tag mismatch for {validation_id}")

    task.mkdir(parents=True)
    for path, data in files.items():
        target = task / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    return f"{image.rsplit(':', 1)[0]}@{pin['imageDigest']}"


def main() -> None:
    parser = argparse.ArgumentParser(description="Download and verify pinned Harbor validation tasks")
    parser.add_argument("selection", choices=["all", "short", "medium", "long", *TASKS])
    parser.add_argument("--out", type=Path, required=True, help="New directory for task folders")
    args = parser.parse_args()
    args.out.mkdir(parents=True)
    for name, pin in TASKS.items():
        if args.selection in ("all", name, pin["horizon"]):
            image = prepare(name, args.out / name)
            print(pin["horizon"], name, pin["treeSha256"], image, flush=True)


if __name__ == "__main__":
    main()
