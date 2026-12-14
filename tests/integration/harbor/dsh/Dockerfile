FROM node:24.24.0-bookworm-slim
ENV DSH_TELEMETRY_DISABLED=1 HOME=/opt/isolated DSH_HOME=/opt/isolated/.dsh DSH_AGENTS_HOME=/opt/isolated/.agents
WORKDIR /opt/cli
RUN mkdir -p /opt/isolated /app && npm install -g pnpm@12.29.0 --no-fund --no-audit --ignore-scripts
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts
ENV PATH=/opt/cli/node_modules/.bin:$PATH
COPY plugin.tgz /opt/swarmbeat.tgz
WORKDIR /app
RUN dsh plugin --profile custom add /opt/swarmbeat.tgz
COPY driver /opt/probe
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
COPY workspace/ /app/
RUN sh /opt/probe/workspace.sh init
