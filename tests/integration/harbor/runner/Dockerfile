FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS harness
ENV DSH_TELEMETRY_DISABLED=1 HOME=/opt/isolated DSH_HOME=/opt/isolated/.dsh DSH_AGENTS_HOME=/opt/isolated/.agents
WORKDIR /opt/cli
RUN mkdir -p "$HOME" && npm install -g pnpm@12.29.0 --no-fund --no-audit --ignore-scripts
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
ENV PATH=/opt/cli/node_modules/.bin:$PATH
ARG DSH=@HOST@
RUN echo '{"private":true}' >package.json && pnpm add -E --ignore-scripts "@deepseek-ai/dsh@$DSH" && test "$(dsh --version)" = "$DSH"
WORKDIR /app
COPY plugin.tgz /opt/swarmbeat.tgz
RUN dsh plugin --profile custom add /opt/swarmbeat.tgz
COPY driver.ts /opt/driver.ts
