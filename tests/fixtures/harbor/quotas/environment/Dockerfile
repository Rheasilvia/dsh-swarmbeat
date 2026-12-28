COPY workspace/ /app/
RUN git init -q --template= && git add --force --all && git -c user.name=Harbor -c user.email=offline@localhost commit -qm baseline && cp -R .git /opt/baseline.git
