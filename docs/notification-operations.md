# Notification scheduler and push worker

Family Manager stores notification rows and push delivery attempts in SQLite. API requests only enqueue attempts; they never perform outbound network I/O.

## Install

```bash
sudo install -m 0644 ops/systemd/chore-tracker-notification-scheduler.{service,timer} /etc/systemd/system/
sudo install -m 0644 ops/systemd/chore-tracker-push-worker.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now chore-tracker-notification-scheduler.timer chore-tracker-push-worker.timer
```

The environment file must contain valid VAPID keys before push delivery is enabled. Keep push disabled while keys are absent.

## Security model

- Subscription endpoints must be HTTPS, resolve exclusively to global addresses, and belong to a supported browser push service.
- The worker revalidates the endpoint immediately before each request, refuses redirects, caps payloads, and uses a five-second timeout.
- HTTP 404/410 and unsafe endpoint changes disable the subscription.
- Transient failures receive two delayed retries, then become `dead`.
- Quiet hours are evaluated in the household timezone and defer queued delivery.
- Notification `dedup_key` values and queue-channel checks prevent duplicate generation/delivery.

## Browser queue durability and rollout

Apply Alembic revision `20261209_web_push_lease` before starting the updated
worker. The nullable lease column preserves old queue rows. A legacy
`processing` row remains recoverable after five minutes; its first reclaim
assigns a new unique owner token.

The browser worker claims and commits one eligible `push:` row at a time. It
then reads policy and delivery data into an immutable snapshot and closes the
database session before DNS, key-file, or provider work. Every result commits
before another row is claimed. Final status changes and subscription disabling
require the exact durable owner token, so an expired worker cannot overwrite a
reclaiming worker or disable its subscription. Native channels and native
worker behavior are unchanged.

Delivery is **at least once**, not exactly once. A process can stop after the
provider accepted a message but before `sent` is committed; recovery may send
that message again. Since browser push exposes no durable receipt here, each
five-minute reclaim increments `possible_duplicate_deliveries` as a bounded
risk metric rather than claiming that a duplicate was observed.

Each invocation claims at most 100 jobs, one at a time, and stops starting new
claims after a 30-second monotonic run budget. A bounded provider call already
in progress may finish after that claim budget.

The worker JSON contains the original `browser` outcome counts plus aggregate
`browser_metrics`: queue depth and oldest queued age, retry/dead counts,
lease/reclaim and possible-duplicate counts, stale results, durations, outcome
counts, and run-budget exhaustion. Endpoints, keys, payloads, lease tokens, and
error text are never included. Gauges are sampled once per run using the queue
index, not by rescanning terminal rows for every claim.

## Verification

```bash
systemd-analyze verify ops/systemd/chore-tracker-*.service ops/systemd/chore-tracker-*.timer
sudo systemctl start chore-tracker-notification-scheduler.service
sudo systemctl start chore-tracker-push-worker.service
sudo journalctl -u chore-tracker-notification-scheduler.service -u chore-tracker-push-worker.service --since today
```

The scripts emit JSON count summaries and aggregate browser queue metrics. An
empty browser outcome object is a successful no-op.
