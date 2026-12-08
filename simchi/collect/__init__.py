"""Host-agnostic CTA collection: the same poller and archiver as live.yml / archive.yml, runnable from a
container on any host, writing to a storage backend (local disk or an S3-compatible bucket).

python -m simchi.collect poll       one live.yml-equivalent run (5 polls, 60 s apart); history kept in storage
python -m simchi.collect archive    archive.yml-equivalent: every missing UTC date of the last 13 days
python -m simchi.collect daemon     poll every 5 minutes and archive daily at 07:37 UTC (the container default)
python -m simchi.collect backup     copy objects missing at the destination (never deletes, never replaces)
python -m simchi.collect watch      check the GitHub collection workflows and alert on failure

Storage is append-only: Storage.put_new refuses to replace an object that exists. Nothing in this package
deletes data. The GitHub workflows live.yml and archive.yml are not changed by it and keep running; run the
container's poller only when the owner moves hosting, otherwise both would spend the CTA request budget
(docs/CTA_TERMS.md). The daemon therefore refuses to start unless COLLECT_ENABLE=1.
"""
