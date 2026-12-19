# Family Calendar on a shared screen

A personal **Focus** view and a paired display are not the same. Focus only hides
Calendar controls; it still uses the signed-in person’s permissions and may show
private information. A paired display has no family account session and receives
only a read-only, display-safe feed.

For everyday Calendar use, see the [Family Calendar guide](family-calendar.md).
Technical setup and incident details are in [Calendar display
operations](operations/calendar-display.md).

## Activate Calendar for one household

Calendar does not activate automatically. During the controlled pilot, a
**platform owner** must first check **Global modules** and then the intended
household:

1. In Ops, open **Global modules** and verify that Calendar is globally
   available. Do not toggle it when it is already enabled. If it is disabled,
   review existing household opt-ins before deciding whether to enable it:
   global enable can restore access to households that already opted in, but it
   does not create a new household opt-in.
2. Select the intended household, open **Household modules**, and choose **Enable
   Calendar** only if its **Stored opt-in** is disabled.

Each required change uses **Confirm module change**, including a fresh change
reason, the current operator password, and a six-digit MFA code. A new Calendar
catalog entry is globally enabled while an existing global setting is preserved;
newly seeded household entries are disabled and a missing household opt-in fails
closed. Global availability alone does not opt in a household.

A household administrator cannot enable Calendar. After the owner enables it,
the administrator can disable it from web **Admin Dashboard → Household Module
Toggles** or mobile **Admin → Household Modules**. They should review account
access in web **Module Access Matrix** or mobile **Module Access**. Disabling
Calendar revokes paired displays; enabling it again never revives them.

## Pair a read-only display

1. On the shared screen, use a dedicated browser profile with no signed-in family
   account and open `/chore/calendar/display`; web shows **A private family
   schedule**. In the mobile app’s signed-out screen, choose **Open paired
   calendar display**, then use **Family display → Pair this read-only screen**.
2. Enter a recognizable **Display name**, then choose **Show pairing code**. The
   eight-character, single-use code lasts five minutes.
3. On a separate signed-in parent device, open web Calendar → **Display controls**
   → **Pair a separate display**, enter the code, and choose **Preview display**.
   On mobile use Calendar → **Displays** → **Pair a display**, enter the **Display
   code**, and choose **Look up display**.
4. Verify the code, device name, approved people, safe layers, and exact preview.
   If anything differs, cancel. On both clients, approval is **Approve this exact
   display**.
5. Choose Today, Week, or Month, then set orientation, text size, theme, rotation,
   and sleep schedule as needed. Chore counts are an optional aggregate layer.

The optional QR opens the signed-in parent verification page; it does not contain
the display code or a device credential. Never send a pairing code to someone
else, add it to a URL, or save a device credential in a shortcut.

## What can appear

Only events deliberately published to a wall display can appear. A family event
may use **Show title (family events)**. A selected-audience event needs **Show a
safe label**; otherwise choose **Keep hidden**. Personal events never appear.

The feed omits attendee names, addresses, notes, links, requests, attendance,
financial data, chore titles, and account actions. Approve only information that
is safe for everyone who can walk past the screen.

## Chime and kiosk safety

A managing parent may enable **Chime for upcoming plans**. A fresh, foreground
display plays one neutral chime five minutes before a timed, published event.
All-day or hidden events do not chime, and missed chimes are not replayed after
sleep, startup, backgrounding, or an offline period. Web requires **Enable
sound** after a user gesture. Mobile follows the device’s current volume and
silent setting and chimes only in the foreground.

For an unattended kiosk:

- use a current browser, synchronized clock, dedicated non-administrator OS
  account, and a persistent browser profile;
- leave the browser sandbox enabled and turn off browser sync, extensions, and
  password saving;
- do not sign a parent into the kiosk or store credentials in its URL, startup
  command, environment, or logs;
- use either the desktop startup facility or a graphical-session supervisor, not
  both, and configure power, screen blanking, orientation, and physical access in
  the operating system;
- after reboot or wake, make sure the screen authorizes before showing a schedule.

The display marks data stale after 90 seconds without an authorized refresh and
clears it after five minutes. It must pair again after 30 days of inactivity.

If the screen is lost, retired, or shows the wrong information, turn it off and
revoke it under **Paired displays**. Remove the dedicated browser profile or
mobile secure storage, review the event’s wall-display setting and approved
people, then pair again with a fresh code. Never use a parent login as a recovery
shortcut. See [Calendar release recovery](operations/calendar-recovery.md) for
module-level recovery.
