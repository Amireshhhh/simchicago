# Hosting, collection and backup

## What runs today (unchanged)

| job | where | what it keeps | how long |
|---|---|---|---|
| `live.yml` | GitHub Actions, at most one run per 5 minutes | `vehicles-<run id>` artifact: `history.csv.gz`, `requests.json` | 14 days (artifact retention) |
| `archive.yml` | GitHub Actions, daily 07:37 UTC | release assets of `history-<YYYY>`: `stats2-`, `traversals-`, `train_station_headways2-<date>.csv.gz` (append-only) | until deleted (never, by rule) |
| `pages.yml` | GitHub Actions | the site | each deploy |

Single points of failure: everything sits with one provider and one repository, and a date whose run artifacts
pass 14 days without being archived cannot be archived. Measured size of the derived archive
(2026-11-13 to 2026-12-05, local copy): stats2 0.146 MB a day, traversals 0.956 MB a day,
train_station_headways2 0.243 MB a day (about 1.35 MB a day in total).

## The portable collector (`simchi.collect`, `deploy/collector/`)

The same poller (`simchi.transit.live`) and archiver (`simchi.transit.archive build`) as the workflows,
in one container, writing to a storage backend:

- a directory (`COLLECT_STORAGE=/data`, a Docker volume), or
- an S3-compatible bucket (`COLLECT_STORAGE=s3://bucket/prefix`, with `S3_ENDPOINT_URL` for providers other than
  AWS, and `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`).

Storage is append-only: `put_new` stores an object only if its name is free (a hard link on disk, a conditional
`If-None-Match: *` write on S3), and no code in the package deletes anything. Layout:

```
runs/<YYYY-MM-DD>/<HHMMSS>Z/history.csv.gz, requests.json     one poll run (like a live.yml artifact; kept, not expired)
history-<YYYY>/stats2-<date>.csv.gz, traversals-..., train_station_headways2-...   (like the release assets)
```

Build and run (from the repository root):

```bash
docker build -f deploy/collector/Dockerfile -t simchi-collector .
```

```bash
docker run -d --restart unless-stopped --env-file collector.env -v simchi-data:/data simchi-collector
```

`collector.env` starts from `deploy/collector/collector.env.example`. The default command is the daemon: one
poll run every 5 minutes (never sooner after the previous start) and the archive once a day at 07:37 UTC.
Hosts that prefer system cron use `deploy/collector/crontab` (one container run per job) instead.

**The daemon refuses to start unless `COLLECT_ENABLE=1`.** live.yml polls with the same CTA keys; two pollers
would double the use of the request budget in `docs/CTA_TERMS.md`. Switching is the owner's decision:

1. Start the container with `COLLECT_ENABLE=0` and check `python -m simchi.collect poll` once by hand.
2. Stop live.yml's chain (repository variable `LIVE_CHAIN=off`) and disable its schedule.
3. Set `COLLECT_ENABLE=1` and restart the container.
4. Keep `archive.yml` running for 14 more days, so every date still in live.yml artifacts reaches the release.

Python packages in the image are installed only from `requirements-collect.lock` (hashes checked).

## Alerts

- **GitHub side** (`.github/workflows/collect-watch.yml`, hourly and after each archive run, read-only): no
  successful live.yml run in 2 hours; the latest archive.yml run failed; a date without `stats2` from the first
  archived date to two days ago (URGENT from 10 days old, before the 14-day artifact expiry).
- **Container side**: every failed poll, archive or backup job.

Channels, any combination: a webhook (`ALERT_WEBHOOK_URL`, POST `{"text": ...}`; a repository **secret** for the
workflows) and a GitHub issue labelled `collection-alert` (`ALERT_ISSUES=on`; a repository **variable**). One issue
stays open; a comment is added only when the list of problems changes. With neither set, problems are only logged.

## Off-site backup (design)

Goal: a second copy of every collected byte with another provider, made daily, verified, and never able to
destroy the first copy.

- **What:** every `history-*` release asset, and every `vehicles-<run id>` artifact of live.yml while it is still
  within its 14 days (the only copy of the raw polls). With the container: everything under `runs/` and `history-*/`.
- **Where:** an S3-compatible bucket outside GitHub (`BACKUP_URL=s3://bucket/prefix`). Recommended bucket settings,
  made by the owner at the provider: versioning on, and object lock (compliance mode) or a lifecycle rule that never
  expires current versions, so that even leaked credentials cannot delete data; credentials limited to
  `PutObject`, `GetObject`, `ListBucket` on that bucket.
- **When:** `.github/workflows/backup.yml` daily at 13:11 UTC (away from archive.yml's 07:37 start; it waits while
  archive.yml runs, and stops for the day when the token has fewer than 500 API calls left, because both share the
  token's rate limit). Container hosts: the `backup` line of `deploy/collector/crontab`.
- **How:** `python -m simchi.collect backup --from SRC --to DST` copies only objects the destination lacks and
  re-reads each copy to compare sha256; a mismatch is alerted and the command fails. Nothing is replaced or deleted.
- **Off until configured:** backup.yml runs only when the repository variable `BACKUP_URL` is set, with the secrets
  `BACKUP_AWS_ACCESS_KEY_ID` and `BACKUP_AWS_SECRET_ACCESS_KEY` (and the variable `S3_ENDPOINT_URL` for non-AWS).
- **Restore:** the same command in the other direction (`--from s3://... --to /data`) fills an empty or partial
  store without touching what is there.
- **Check:** the watch workflow covers the GitHub copy. For the bucket, `python -m simchi.collect ls --storage
  s3://...` lists what it holds.

Verified in this repository (December 2026, in a container with Docker): the image builds from the lock; the
daemon refuses without `COLLECT_ENABLE=1`; a poll without keys made 0 CTA requests and stored its run; a second
write to the same name was refused on disk and on an S3 emulator (moto), including a write that skipped the
existence check; `backup` copied 2 objects, then 0 on the second run, and the copies' sha256 matched.
