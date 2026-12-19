# Calendar display operations

Calendar displays are separately paired, read-only devices. They do not hold a
parent account session or gain access to account APIs. The end-user procedure is
in the [shared-display guide](../calendar-display.md); module shutdown and
recovery are covered by [Calendar release recovery](calendar-recovery.md).

## Activation authority

Calendar is an opt-in module and fails closed when the household opt-in record is
absent. During the pilot, activation remains **PLATFORM_OWNER**-only. The owner
must inspect both scopes, but changes only the state that needs changing:

1. In Ops → **Global modules**, verify Calendar's global availability. Do not
   toggle it when it is already enabled. If it is disabled, first inspect stored
   household opt-ins: enabling the global gate can restore effective access for
   every household whose stored opt-in is already enabled.
2. Select the target household and compare **Stored opt-in**, **Global access**,
   and **Effective access**. Use **Enable Calendar** only when that household's
   stored opt-in is disabled and the global gate is enabled.

The household panel reports **Stored opt-in**, **Global access**, and **Effective
access** separately. A global enable does not create household opt-ins and must
not be treated as permission to activate other households.

The Calendar migration creates a missing global catalog entry enabled, without
overwriting an existing global setting. It seeds missing household entries
disabled; a missing household entry also denies access. Global shutdown preserves
stored household opt-ins, so a later global enable may restore access to homes
that had already opted in. Check those records before changing the global gate.

Every necessary owner change opens **Confirm module change** and requires a fresh
**Change reason**, **Current operator password**, and **Six-digit MFA code**. The
server rechecks recent authentication, performs a compare-and-set against the
displayed state, and records the result in the platform audit trail as
`module.global_access_changed` or `module.household_access_changed` with the
reason and previous/new state.

A **PARENT_ADMIN** sees locked-off Calendar in web **Admin Dashboard → Household
Module Toggles** and mobile **Admin → Household Modules**. They cannot enable it
during the pilot, but can disable it after owner activation. Review per-account
access in web **Module Access Matrix** or mobile **Module Access**. Role defaults
and explicit user overrides apply only after the global and household gates are
both open.

Disabling the global or household gate suppresses queued Calendar alerts,
revokes affected displays, and expires approved pairing exchanges. Removing a
user’s Calendar view access shuts down that user’s Calendar state; removing a
manager’s access revokes displays they approved. Re-enabling a gate never revives
a display or exchange. Do not toggle or revoke an already-correct state merely
to repeat these effects.

## Pair and approve

1. Open `/chore/calendar/display` on the display. It creates a device challenge
   locally and shows an eight-character code for five minutes.
2. On the parent device use web Calendar → **Display controls** → **Pair a
   separate display**, or mobile Calendar → **Displays** → **Pair a display**.
   Look up the code, choose the policy, and refresh the exact preview after any
   policy change.
3. Verify the code, device name, people, safe layers and exact preview before
   approving. Approval must include the `expected_challenge` fingerprint from
   that lookup. If the challenge or policy changes, look up the device and
   review the preview again.
4. The display performs a one-use exchange. The web cookie is path-scoped with
   `Secure`, `HttpOnly` and `SameSite=Strict`. Native keeps its credential in
   secure storage. A display credential is never accepted outside `/calendar/display/*`
   and cannot sign in to a family account.

Pairing lookup sends the normalized code in the request body. Codes, challenges,
pairing IDs, credentials, exchange tokens, and household identifiers do not
belong in URLs, query strings, logs, screenshots, or support messages. The
optional QR, generated with `segno==1.6.6`, contains only the same-origin
parent verification address and no user code. The parent still verifies the
code shown on the display.

## Privacy and authorization

The feed contains only approved safe titles or labels, local times, visual
accents, and optional aggregate chore counts. It excludes attendee identifiers
and names, addresses, notes, links, requests, attendance, financial data, chore
titles, and account actions. Family events may publish their title; selected
events require an approved safe label; personal and hidden events are absent.

Every refresh rechecks revocation, 30-day idle expiry, approving-parent activity
and management access, global and household gates, user access, policy, and
source state. Account changes require a signed-in session and CSRF protection.
A mixed account-session/display-credential request fails closed. Preserve
`Cache-Control: private, no-store` on feed responses. The display must blank
before its first refresh after browser restore, device resume or system wake.

The suggested refresh interval is 30 seconds with jitter. An authorized response
rotates the credential; the immediately previous credential has a 90-second
response-loss grace period. Feed data stays in process memory, becomes stale at
90 seconds, and is cleared after five minutes. A revocation response erases the
stored display credential and returns to pairing.

## Linux kiosk runbook

Use a dedicated unprivileged graphical-session account and persistent Chromium
profile. Keep browser sandboxing enabled; disable sync, extensions, downloads,
password saving, and account sign-in. Do not add a caching proxy: display
responses are private and non-cacheable.

Example user-level service; replace the browser executable and origin for the
host:

```ini
[Unit]
Description=Family Manager Calendar display
After=graphical-session.target network-online.target
Wants=network-online.target
StartLimitIntervalSec=120
StartLimitBurst=5

[Service]
ExecStart=/usr/bin/chromium --kiosk --no-first-run --disable-sync --user-data-dir=%h/.calendar-kiosk https://family.example/chore/calendar/display
Restart=always
RestartSec=10

[Install]
WantedBy=graphical-session.target
```

Use either this supervisor or the desktop startup facility, not both. Confirm the
service has the real Wayland or X11 session and keyring access. Use OS controls
for power recovery and physical lockdown. Stop the service before browser
maintenance. Never put a pairing code or credential in the unit, command line,
environment, URL, or logs.

## Incident response

1. Turn off the screen and revoke it from a trusted parent session.
2. Stop the kiosk and remove its dedicated profile, or erase the native secure
   storage entry.
3. Review audit/request metadata using opaque display IDs only; do not collect
   feed contents, pairing codes, credentials, or private screenshots.
4. Correct the event publication or display policy, then pair into a fresh
   isolated profile. Do not restore the old profile backup.

If connectivity is interrupted, confirm the stale warning at 90 seconds and a
blank screen by five minutes. After reconnection, wake, browser restart, and OS
restart, verify that authorization precedes the first schedule paint. A revoked
or disabled device must pair again; do not substitute a parent login.
