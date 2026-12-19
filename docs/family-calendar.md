# Family Calendar

Family Calendar keeps personal plans, shared family plans, availability, and
read-only source overlays in one place. Web and mobile provide **Today**,
**Week**, **Month**, and **Agenda** views.

## View the right schedule

Use **People** and **Filters** to narrow what is drawn. You can filter people,
audience, busy/free/tentative status, conflicts, tags, location, homeschool
plans, and completed chores. Events remain the primary Calendar layer; optional
read-only layers are **Chores**, **Attendance**, and **Birthdays**.

Filters affect the view only. Availability checks still use every required
participant, driver, and resource, including conflicts hidden by the current
filters. Parents can see a child’s personal plans for supervision; siblings
cannot. A parent’s private plan remains visible only to its owner. Creator-only
notes do not become visible merely because another parent can supervise the
plan.

## Add, propose, and share

On web, parents use **+ Add event** and children use **+ Add my plan**. Mobile
uses **Add event**. Set **Who can see it?** to **Personal**, **Selected people**,
or, where permitted, **Whole family**.

- A parent may save a personal, selected-people, or whole-family event directly.
- A child’s **Save for me** creates a personal plan.
- On web, **Ask to share** saves a new plan privately, or keeps an existing
  personal plan private, while requesting a selected-people audience.
- On web, a child with Calendar management access can also use **Requests →
  Propose an event** for a standalone **Everyone** or **Selected people** idea.
  It creates no personal or shared event until a parent approves it.
- On mobile, **Ask to share** for a new plan and **Requests → Ask to share a
  plan** send a standalone proposal for **Everyone** or **Selected people**. No
  Calendar event is created unless a parent approves it. Sharing an existing
  personal plan leaves that plan private while the request is pending.
- In **Requests**, a parent can **Approve**, **Edit & approve**, **Suggest a
  change**, or **Decline**. An existing shared plan does not change until
  approval. Declining or withdrawing leaves an existing source plan personal;
  a declined standalone proposal creates no event.

Before saving, open **Find a time, transport, and resources** / **Check time** on
web or **Availability** / **Check availability** on mobile. Required conflicts
and incomplete search coverage can block saving. Optional clashes are warnings;
when acknowledgement is offered, confirm it explicitly. Availability is checked
again on save and when a parent reviews a sharing request.

## Repeat and edit

Use **Repeat this event** for daily, weekly, monthly, or yearly recurrence, an
interval, and an end date or occurrence count. **Calendar edge cases and
exceptions** provides skipped dates, additional dates, short-month and leap-day
behavior, daylight-saving choices, and **Next occurrences** preview.

When editing a recurring occurrence, choose **Only this event**, **This and
following events**, or **Entire series**. Moving or cancelling one occurrence
creates an exception rather than rewriting the earlier series history.

Open the occurrence you intend to inspect, then choose **Edit** when permitted.
For a repeating plan, confirm the edit scope before saving. Attendance links and
the return controls below preserve the selected child and date.

## Overlays and attendance

Overlays are projections from their source modules; Calendar does not perform
the source action. A chore shown in Calendar is not completed or paid there.
The Attendance layer shows recorded attendance, not planned school events.
Birthdays require an authorized Family Tree source with a precise date.

A homeschool plan is also not an attendance record. From its event, choose
**Record attendance** or **View attendance**. Web Homeschool provides **Return to
Calendar**; mobile provides **Back to Calendar**. From Homeschool, **Planned ·
event title** opens the matching Calendar occurrence, with **Return to
attendance** on web or **Back to Homeschool** on mobile. These paths preserve the
child and date. Moving or cancelling a plan changes the planning marker only;
record or edit attendance separately and save it explicitly.

If an overlay source is unavailable, Calendar can continue without that layer
and shows its source warning. Removing an overlay from view does not delete the
source record.

## Reminders

An event can have up to five reminders: at start, before the event, at a local
time, or time to leave. Time-to-leave requires a driver transport leg. Delivery
uses the recipient’s Calendar consent, category preferences, quiet hours, and
enabled in-app, browser-push, or mobile-push channels. Browser and device
notification permission is separate. There is no email or SMS Calendar channel.

On web, open **Calendar settings → Calendar reminders**. On mobile, use
**Reminders**; device permission remains under Notifications. A reminder does
not grant event visibility or replace an invitation. Offline devices, background
limits, permission changes, and notification providers can delay or prevent
delivery; changed and cancelled plans invalidate obsolete deliveries.

## Print and iCalendar files

On web, a parent can use **Calendar settings → Take a copy → Print current
view**. A permitted child has **Preview print / save** on the signed-in Calendar
page. Both roles review the exact, complete current range before the app checks
permission again and opens the browser print/save dialog. The copy contains only
event dates, times, titles, the range, time zone, and the appropriate member
legend; it omits notes, addresses, attendance, and other overlays. A child copy
is restricted to that child’s own personal plans.

Web **Calendar settings → Take a copy** also offers **Export .ics**. Print and
export use the current range and filters. Export is limited to 62 days and 500
occurrences. For a child, both actions require current parent consent. A saved or
downloaded copy cannot be revoked.

Parents can use web **Import iCalendar** or mobile **Files → Import and export**
to choose an `.ics` file, review time zones, duplicates, conflicts, and
exceptions, then import. Imported plans are private unless a parent deliberately
publishes each one. The file limit is 2 MiB. This is a one-time file transfer,
not an external calendar subscription or continuing synchronization.

Mobile **Files → Import and export** can **Export visible range (.ics)** and share
the temporary file. On supported native devices, **Preview print / save** shows
the same reduced, role-scoped schedule before a fresh consent check and native
print/save handoff. Available destinations depend on the device’s print services;
this is not a physical-device validation claim.

## Personal focus and paired displays

Web **Focus** and the mobile personal focus view use the signed-in account’s
permissions; they are suitable for that person’s own screen, not an unattended
or shared kiosk. For a household screen, pair a separate read-only display with
a five-minute code and an approved safe-feed preview. See [Family Calendar on a
shared screen](calendar-display.md) and [Calendar display
operations](operations/calendar-display.md).
