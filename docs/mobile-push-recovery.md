# Android direct reminder recovery

Android reminder status is owned by the authenticated app shell and native
`FamilyDirectAlerts` module. Status checks create/read the local channel but do
not prompt, opt in, or perform network access. Enable is an explicit per-module
action: create the channel, request OS permission when required, fetch and verify
the snapshot for the expected actor and household, then persist and arm it.
Partial or failed enablement must not be reported as active.

On app foreground, relevant edits, periodic network work, and an optional
self-hosted distributor wake, reconcile from the authoritative server snapshot.
Transient failures retain the last valid snapshot only until its lease expires.
Changed actor, household, session binding, or a 401/403 is revocation: cancel
alarms, jobs, posted notifications, and local consent. Disable and logout do the
same and invalidate in-flight work. A notification tap opens only the signed-in
notifications inbox for the matching account; it never follows a payload URL.

## Offline limitations

Late sync is unavoidable under Doze, force-stop, vendor battery restrictions, or
network loss. While offline, the device cannot learn that a reminder was edited,
read, dismissed elsewhere, muted, or that membership/access was removed. It may
therefore show a previously cached generic alert until expiry. Signing out or
losing access on another device or at the server also cannot erase this phone's
cached state until local logout or reconnect; users handling sensitive access
changes should bring the phone online and open the app, or clear its app data
under an approved recovery procedure.

If the optional distributor fails, remove/disable it and verify foreground plus
periodic sync; do not switch Android to Expo or a Firebase-backed fallback.
Browser recovery and legacy iOS Expo/APNs recovery are separate and must retain
their own consent and evidence.

## Recovery proof checklist

- Correct package/signing identity upgraded without clearing data.
- Permission denial stays off; explicit module opt-in arms only authorized data.
- Snapshot identity/binding and lease refresh match the signed-in account.
- Offline generic alert appears on `family_direct_alerts_v1` and opens the inbox.
- Reboot/time change/app update re-arm within documented timing limits.
- Cancellation, disable, logout, session replacement, and access loss clear work
  after local action or reconnect; the offline limitation is disclosed.
- Operation without the optional distributor is verified; distributor wake, if
  enabled, triggers sync only and contains no reminder content.

Record observed results, not inferred provider or build status. Source tests and
successful API responses alone are not device proof.
