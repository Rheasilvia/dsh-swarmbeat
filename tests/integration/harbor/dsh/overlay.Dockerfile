FROM ${BASE_IMAGE}
COPY --from=runtime /usr/local/bin/node /opt/cli/bin/node
COPY --from=runtime /opt/cli /opt/cli
COPY --from=runtime /opt/swarmbeat.tgz /opt/swarmbeat.tgz
COPY --from=runtime /opt/isolated/.dsh /opt/isolated/.dsh
COPY --from=runtime /opt/probe /opt/probe
ENV DSH_TELEMETRY_DISABLED=1 HOME=/opt/isolated DSH_HOME=/opt/isolated/.dsh DSH_AGENTS_HOME=/opt/isolated/.agents
ENV PATH=/opt/cli/bin:/opt/cli/node_modules/.bin:$PATH
