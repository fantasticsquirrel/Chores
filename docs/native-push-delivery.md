# Notification delivery paths

Family Manager has distinct delivery paths. Do not treat one path's consent,
provider acceptance, or health as proof for another.

## Current Android direct reminders

`FamilyDirectAlerts` fetches the bounded authenticated direct snapshot, stores a
lease of at most 24 hours, and reconciles one next inexact alarm. It posts only
generic text through `family_direct_alerts_v1`; the snapshot contains opaque keys
and timing, not titles, people, event IDs, private URLs, or credentials. Local
module consent and OS permission are required in addition to server access.

Foreground use and a network-constrained system job refresh the snapshot. An
optional self-hosted UnifiedPush-compatible distributor can wake a bounded sync,
but is neither a payload transport nor a prerequisite. Android direct reminders
have no Expo, Firebase, FCM, Google Play Services, or browser-push dependency.

## Legacy remote push and browser delivery

The durable worker entrypoint still processes three independent queues:

```bash
PYTHONPATH=backend python backend/scripts/process_push_deliveries.py
```

- `browser`: existing Web Push attempts.
- `native`: legacy Expo delivery for iOS and already-installed older Android
  clients. Older Android remote messages continue to target their established
  `household` channel. A ticket is only provider acceptance; a successful receipt
  is provider-side delivery, not proof that a device displayed it.
- `direct_wake`: optional self-hosted distributor wake-ups that request sync and
  contain no reminder payload.

Current Android installations must not be enrolled into the legacy Expo path.
Legacy iOS remains isolated in the iOS runtime and keeps its existing Expo/APNs
configuration. `NATIVE_PUSH_ENABLED` controls that legacy remote path, not Android
direct reminders. Browser settings remain independent and may rely on the user's
browser push service.

Run the entrypoint repeatedly using the deployment's normal database and secret
handling. It prints separate bounded status objects. Never log destinations,
credentials, cookies, or provider responses containing identifiers. Retry,
claim-lease, authorization, quiet-hour, and receipt semantics for the retained
browser/legacy queues remain unchanged.

## Operational limits and proof

Doze, vendor battery policy, force-stop, and lack of connectivity can delay sync
or alarms. A phone may display a previously cached generic reminder before a
cancellation, access loss, sign-out, or changed membership reaches it. Lease,
expiry, identity binding, reconnect reconciliation, and content minimization
bound this risk; they do not eliminate the offline window.

Verification must distinguish: snapshot fetched, alarm armed, wake accepted,
legacy provider accepted, provider receipt OK, notification posted, and person
opened the inbox. Only observation on an approved installed device proves local
display. This document describes supported behavior; it does not claim that an
APK was built, installed, or deployed.
