# Optional Android direct wake

Direct wake is an optional, Google-independent sync hint for the Android direct-alert client. It is not a notification channel and does not contain notification content. The periodic and foreground direct-snapshot sync paths remain authoritative and work when direct wake is disabled or unavailable.

## Operator activation

The feature is off by default. Set `DIRECT_WAKE_ORIGIN` to the exact origin of the operator-controlled private ntfy instance, for example:

```text
DIRECT_WAKE_ORIGIN=https://ntfy.family.multihost.ing
```

The value must be one lowercase HTTPS origin with a public DNS name. User info, all IP literal forms, localhost/reserved names, ports, paths, query strings, fragments, public `ntfy.sh`, and its subdomains are rejected at configuration load. The API accepts only the exact current ntfy Android distributor form: the configured origin followed by `/up`, exactly 12 ASCII alphanumeric characters, and mandatory `?up=1`. Other topic characters, paths, queries, fragments, trailing markers, and user-controlled hosts are rejected.

No credentials are provisioned and there is no registration test send. The ntfy instance must already allow anonymous write-only publishing to its `up*` topics. Direct wake does not activate or alter Expo native push or browser push.

## API integration

Mount `app.api.direct_wake.router` under the existing `API_PREFIX`. The router exposes one authenticated current-session resource:

- `GET /push/direct/wake` returns exactly `{"origin": string|null, "registered": boolean}` with `Cache-Control: private, no-store`. It is read-only: malformed, expired, revoked, or configuration-inactive records report `registered: false` without deletion, commits, or settings changes. Cleanup occurs on writes or in the worker.
- `PUT /push/direct/wake` is CSRF-protected and accepts `endpoint`, RFC WebPush `p256dh` and `auth` keys, the current direct-snapshot `binding`, and a non-empty subset of `calendar`/`chores`.
- `DELETE /push/direct/wake` is CSRF-protected, current-session scoped, idempotent, and remains available while the operator setting is off.

Routes perform no provider I/O. Registration is stored as the private `NotificationPreference.module_key` namespace `direct_wake:<auth_session_id>`. Existing preference readers explicitly select `chores` and `calendar`, so endpoint and key material are never returned by notification preference UI APIs. A user is bounded to eight live session registrations; malformed, revoked, expired, generation-stale, and excess old records are removed during registration/deletion writes or worker processing.

## Snapshot owner adapter

`app.services.direct_wake.snapshot_service_adapter` is the single core integration seam. It imports:

```python
app.services.direct_alerts.build_direct_alert_snapshot(
    session,
    user=user,
    auth_session=auth,
    now=now,
)
```

The result must be the v1 direct snapshot contract. Registration verifies actor, household, session binding, and requested enabled modules, then stores the initial stable projection fingerprint. That baseline prevents backfill wakes. The worker fingerprints only opted-in `enabled` values and authorized alert `key/module/due_ms/expires_ms`; it excludes volatile `now_ms` and `valid_until_ms`. Additions, changes, cancellations, and module-enable changes therefore wake a bounded sync without duplicating projection policy.

## Worker and delivery safety

`backend/scripts/process_push_deliveries.py` runs a bounded, oldest-checked-first direct-wake pass alongside the unchanged browser and Expo workers. It rechecks the exact user, household, auth-session ID, credential generation, expiry/revocation state, binding, endpoint, and keys. Database work is committed before network I/O. Claims and results use compare-and-swap updates so stale workers cannot overwrite replacement registrations.

Delivery uses `pywebpush.WebPusher.encode` with RFC 8291 `aes128gcm` encryption. The only plaintext is the exact byte string `fm-sync-v1`; no user, household, alert, URL, or session data is in the payload. HTTP disables redirects, environment proxy/netrc use, bounds connect/read time and response consumption, and revalidates the operator origin and endpoint immediately before sending. Gone endpoints (`404`/`410`) are removed; transient failures use bounded retries and throttling. Provider responses and private registration values are not logged or placed in errors.

Rollback is immediate: remove `DIRECT_WAKE_ORIGIN` and restart workers/API processes. Registrations become inactive and GET reports `origin: null, registered: false`; authenticated clients can still DELETE their own record.

## Protocol references

- [ntfy UnifiedPush publishing](https://docs.ntfy.sh/publish/#unifiedpush)
- [ntfy topic grammar](https://docs.ntfy.sh/publish/#picking-a-topic)
- [ntfy Android distributor endpoint generation](https://github.com/binwiederhier/ntfy-android/blob/main/app/src/main/java/io/heckel/ntfy/up/BroadcastReceiver.kt)
