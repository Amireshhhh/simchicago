# CTA collector: the live.yml poller and archive.yml archiver in one container, for any host.
# Build from the repository root:  docker build -f deploy/collector/Dockerfile -t simchi-collector .
# Run (see docs/HOSTING.md):        docker run -d --restart unless-stopped --env-file collector.env -v simchi-data:/data simchi-collector
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 COLLECT_STORAGE=/data PYTHONPATH=/app
WORKDIR /app
COPY requirements-collect.lock ./
RUN python -m pip install --no-cache-dir --require-hashes -r requirements-collect.lock
COPY simchi ./simchi
COPY data ./data
# simchi runs from /app through PYTHONPATH (no build backend to fetch: every installed package is in the lock)
RUN useradd --system --uid 10001 collector && mkdir -p /data && chown collector /data
USER collector
VOLUME ["/data"]
# Poll every 5 minutes, archive daily at 07:37 UTC; refuses to start unless COLLECT_ENABLE=1.
CMD ["python", "-m", "simchi.collect", "daemon"]
