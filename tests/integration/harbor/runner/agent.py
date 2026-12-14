import asyncio
import json
import re

from openenv.harbor.deepseek_harness import DSH_KEY_ENV, InterceptDeepSeekHarness


async def image_id(session: str) -> str:
    from harbor.environments.docker.docker import _sanitize_docker_compose_project_name

    async def docker(*args: str) -> str:
        process = await asyncio.create_subprocess_exec(
            "docker", *args, stdout=asyncio.subprocess.PIPE
        )
        output, _ = await process.communicate()
        if process.returncode:
            raise ValueError("Cannot inspect Harbor task image")
        return output.decode().strip()

    project = _sanitize_docker_compose_project_name(session)
    container = await docker(
        "ps", "-q", "--filter", f"label=com.docker.compose.project={project}",
        "--filter", "label=com.docker.compose.service=main",
    )
    if not re.fullmatch("[0-9a-f]{12,64}", container):
        raise ValueError("Expected one running Harbor task container")
    image = await docker("container", "inspect", "--format", "{{.Image}}", container)
    if not re.fullmatch("sha256:[0-9a-f]{64}", image):
        raise ValueError("Missing Docker image digest")
    return image


class SwarmBeat(InterceptDeepSeekHarness):
    @staticmethod
    def name():
        return "swarmbeat-local"

    def get_version_command(self):
        return "dsh --version"

    def configure(self, plan: dict, config: dict):
        self.track = plan["suite"]["track"]
        self.host = plan["host"]
        self.driver = config
        self._intercept_config.update(
            web_fetch=False,
            effort="high" if plan["thinking"] else "none",
            context_window=plan["pricing"]["context_tokens"],
            max_tokens=plan["sampling"]["max_tokens"],
        )

    async def install(self, environment):
        installation = await self.exec_as_agent(
            environment,
            command=(
                'set -eu; test "$(dsh --version)" = "$PIN"; '
                'test -z "${DEEPSEEK_API_KEY+x}"; test ! -e /tests/test.sh; '
                'test ! -e /tmp/receipt.json; test "$HOME" = /opt/isolated; '
                'cd "$DSH_HOME/profiles/custom"; '
                'sha256sum node_modules/dsh-swarmbeat/lib/index.js; '
                'cp pnpm-lock.yaml /logs/agent/profile-lock.yaml; '
                'cp /opt/cli/pnpm-lock.yaml /logs/agent/cli-lock.yaml'
            ),
            env={"PIN": self.host},
        )
        digest = installation.stdout.split()[0]
        (self.logs_dir / "installation.json").write_text(json.dumps({
            "image_sha256": await image_id(environment.session_id),
            "installedHost": digest,
            "host": self.host,
        }))
        if digest != self.driver["installedHost"]:
            raise ValueError("Installed host digest mismatch before inference")

    async def run(self, instruction, environment, context):
        patch = [
            *self._patch(),
            {"id": "swarmbeat", "config": {"maxLiveWorkers": self.driver["maxLiveWorkers"]}},
            {"insert": [{"id": "local-driver", "name": "/opt/probe/driver.ts", "config": self.driver}]},
        ]
        await self._upload_config_text(
            environment,
            content=json.dumps(patch),
            remote_path="/tmp/driver.yml",
            filename="driver.yml",
        )
        await self.exec_as_agent(
            environment,
            command=(
                "set -eu; chmod 444 /tmp/driver.yml; "
                "sh /opt/probe/start.sh > /logs/agent/status.log 2>&1; "
                "cp /tmp/receipt.json /logs/agent/receipt.json"
            ),
            env={"GOAL": instruction.strip(), DSH_KEY_ENV: self._intercept_config["api_key"]},
        )
        if self.track == "A":
            await self.exec_as_agent(environment, command="sh /opt/probe/workspace.sh export")
