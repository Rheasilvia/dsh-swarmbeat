import json

from openenv.harbor.deepseek_harness import DSH_KEY_ENV, InterceptDeepSeekHarness, profile_patch

from model import CONTEXT, MODEL, OUTPUT


class SwarmBeat(InterceptDeepSeekHarness):
    @staticmethod
    def name():
        return "swarmbeat"

    def get_version_command(self):
        return "dsh --version"

    def configure(self, host, digest, port, token, task, timeout):
        self.task_id = task
        self.timeout = timeout
        self.host = host
        self.digest = digest
        self.port = port
        self.token = token

    async def install(self, environment):
        await self.exec_as_agent(
            environment,
            command="""
                set -eu
                test "$(dsh --version)" = "$PIN"
                test -z "${DEEPSEEK_API_KEY+x}"
                test ! -e /tests/test.sh
                test ! -e /solution
                test "$HOME" = /opt/isolated
                if test "$TASK_ID" = quotas; then
                    test "$PWD" = /app
                    test -z "$(git status --porcelain)"
                fi
                echo "$DIGEST  $DSH_HOME/profiles/custom/node_modules/dsh-swarmbeat/lib/index.js" | sha256sum -c
            """,
            env={"PIN": self.host, "DIGEST": self.digest, "TASK_ID": self.task_id},
        )

    async def run(self, instruction, environment, context):
        patch = profile_patch(MODEL, f"http://host.docker.internal:{self.port}", "none", CONTEXT, OUTPUT, False)
        patch += [
            {"id": "swarmbeat", "config": {"maxLiveWorkers": 2}},
            {"insert": [{"id": "local-driver", "name": "/opt/driver.ts"}]},
        ]
        await self._upload_config_text(
            environment, content=json.dumps(patch), remote_path="/tmp/driver.yml", filename="driver.yml"
        )
        await self.exec_as_agent(
            environment,
            command="""
                set -eu
                test -f /.dockerenv
                DSH_PERMISSION_MODE=danger-full-access dsh custom --patch /tmp/driver.yml
                test -s /logs/agent/receipt.json
                test "$TASK_ID" = quotas || exit 0
                export GIT_DIR=/opt/baseline.git GIT_WORK_TREE=/app
                git add --force --all
                git diff --cached --binary --full-index --no-renames --no-ext-diff HEAD > /tmp/dsh.patch
                if grep -Fq -- "$OPENENV_DSH_API_KEY" /tmp/dsh.patch; then exit 1; fi
                mv /tmp/dsh.patch /tmp/workspace.patch
            """,
            env={"GOAL": instruction.strip(), DSH_KEY_ENV: self.token,
                 "TASK_ID": self.task_id, "TRIAL_TIMEOUT": str(self.timeout)},
        )
