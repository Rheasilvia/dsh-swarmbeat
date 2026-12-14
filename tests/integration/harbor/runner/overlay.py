import re
import subprocess
from pathlib import Path

from .plan import fingerprint, fixture_digest


def pinned_base(source: str, digest: str) -> str:
    name, delimiter, pin = source.partition("@")
    if delimiter and pin != digest:
        raise ValueError("Task base image digest differs from the lock")
    if not re.fullmatch(r"[a-z0-9][a-z0-9./:_-]*(?::[\w.-]+)?", name):
        raise ValueError("Expected a Docker base image")
    repository = name.rsplit(":", 1)[0] if ":" in name.rsplit("/", 1)[-1] else name
    return f"{repository}@{digest}"


def overlay_tag(digest: str, host: str, archive_sha256: str) -> str:
    key = fingerprint(
        {
            "base_image_digest": digest,
            "dsh_pin": host,
            "archive_sha256": archive_sha256,
        }
    )
    return f"swarmbeat-harbor:{key}"


def overlay_image(context: Path, base: str, host: str, archive_sha256: str) -> str:
    digest = base.split("@")[1]
    image = overlay_tag(digest, host, archive_sha256)
    revision = fixture_digest(context)
    label = "swarmbeat.harbor.context"
    cached = subprocess.run(
        [
            "docker",
            "image",
            "inspect",
            "--format",
            '{{index .Config.Labels "' + label + '"}}',
            image,
        ],
        capture_output=True,
        text=True,
    )
    if cached.returncode == 0 and cached.stdout.strip() == revision:
        return image
    local = "swarmbeat-harbor-base:" + digest.removeprefix("sha256:")
    if subprocess.run(
        ["docker", "image", "inspect", base], capture_output=True
    ).returncode:
        subprocess.run(["docker", "pull", base], check=True, stdout=subprocess.DEVNULL)
    subprocess.run(["docker", "tag", base, local], check=True)
    subprocess.run(
        [
            "docker",
            "build",
            "--quiet",
            "--label",
            f"{label}={revision}",
            "--build-arg",
            f"BASE_IMAGE={local}",
            "--tag",
            image,
            str(context),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
    )
    return image
