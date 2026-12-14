RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
COPY workspace/ /app/
RUN sh /opt/probe/workspace.sh init
