# Family Manager calendar

**One event, the right people, no double entry.** A family schedule for phones, the web and the kitchen wall. Start with the family workflows in 01–11. Sections 12–17 cover the build and acceptance checks; 18 lists the sources. The companion [interactive preview](../design/family-calendar-preview.html) opens in a browser with fictional data and resets on reload.

## 01 · One family schedule

**Give each person a calendar, but keep one copy of each event.** A parent can look at the whole household, just one child, or the people who need to be somewhere together. A child can make plans without being able to change everyone else’s schedule.

### A Tuesday that actually works

1. Sam adds library club to his calendar, then taps **Ask to share**. His sister Jo doesn’t see his request. Both parents can review it.
2. A parent picks Sam and Jo for the club, 3:30–5:00. Jo has piano until 4:00. Even with Jo’s calendar hidden, the editor flags the overlap and offers a later start.
3. The parent chooses a new time, adds a pickup for Alex, and approves. Alex’s pickup blocks only the drive, not the entire club. Sam sees the approved plan once. Nobody has to type it again.
4. The parent tags it **Homeschool** for the two students. It appears as planned on both attendance calendars. After club, the parent records who actually attended. A cancellation would never erase a school record.
5. The kitchen screen shows only what the family chose to put on it. It can say “Pickup · 5:45” without displaying the address, private notes or the rest of Alex’s day.

### What belongs in the first complete release

- Web and native calendars for parents and children, approvals, selected groups, recurring events, search, filters, availability, reminders and accessible scheduling.
- Optional attendance and chore layers, two-way navigation between school plans and records, and links to the modules that own the underlying information.
- Full-screen Today, Week and Month in both clients, plus a paired, read-only browser for an always-on Linux display. Printable schedules and portable calendar files.

**Keep separate:** a calendar appointment is a plan, an attendance entry is evidence, and a chore is work. None silently creates or completes either of the others. External account sync is an extension, not a prerequisite for household scheduling.

## 02 · Views, filters and search

### Everyday layout

| View | What the family sees |
| --- | --- |
| Today / Day | Now, next, all-day strip, a time line and a collapsible task list. Today jumps back from any date. |
| Week | Seven days, timed blocks side by side, a current-time marker and a separate all-day lane. Compare people in columns on a selected day. |
| Month | A true month grid with leading/trailing dates, multi-day bars, visible event titles and “+3 more” opening the day list. |
| Agenda | A chronological, searchable list grouped by day. Show upcoming first; offer past events and a printable filtered week or month. |

Default to Week on a wide parent screen and Today on a phone or child account. Remember the last view per person and device. Mobile Week uses a seven-day strip with an agenda underneath; landscape can expand to the full grid. Swipe or use previous/next buttons, a date picker, and a week-start setting (Sunday by default). Support 12/24-hour time.

### Filters that stay understandable

- **People:** Everyone, Me, all children, one child or any combination. Match any participant or driver by default. **Together** requires all selected people; **Only these people** excludes larger groups. Offer **Also visible to them** separately. A recital Sam attends but Jo can see does not match Sam + Jo Together.
- **Layers:** Events on; Chores, Attendance and Birthdays off initially. **Homeschool plans** is an event filter, independent of recorded attendance. Offer scope, tag, status, busy/free, conflicts, location and date range. Show only authorized options.
- Combine groups with AND, choices within a group with OR. Search authorized titles, places, descriptions and tags. Count a shared occurrence once, even when it matches several people or layers. Show active filters, **Clear**, and “Nothing matches” separately from “No plans.”
- Save named views such as “School week” and “Weekend rides.” Preserve date, scroll, filters and focus on return. A removed member must never make a saved filter expand silently to Everyone.

Use the app’s themes, names plus color, icons plus text, keyboard navigation, screen-reader date summaries, reduced motion and at least 44-point touch targets. Every drag action has a form alternative.

## 03 · Who sees and changes what

**Visibility, attendance and notifications are separate choices.** “Family” means shared with the whole household. “Selected” means the chosen people, not a hidden copy in every sibling’s calendar. Show a plain-language audience preview before saving.

| Item | Who can see it | Who may change the plan |
| --- | --- | --- |
| Child’s own event | That child and authorized parents. Label it “You and your parents.” | Child creator and managing parents. |
| Parent’s personal event | Only that parent. Others get no details. | Owner only, even when another parent is an admin. |
| Family event | All active household members with Calendar access. | Managing parents. |
| Selected people | Selected people and organizer. If any child participates, parents can supervise. | Organizing parent and participating or supervising managing parents. |
| Pending request | Requester and authorized parents; never siblings, other invitees or a display. | Requester can revise or withdraw; managing parents decide. |
| Paired display | Only a separate, approved list of safe fields. | No edits, approvals or private drill-down. |

### Permission rules

- Both parent roles can view all their children’s plans, even when a child has no login. Calendar **view** never permits event writes. **Manage** is still limited by role and item: a child cannot approve, assign other members, publish to a screen or read a sibling’s personal plans. Personal alert choices cannot change somebody else’s settings.
- Family visibility follows active membership for current and future occurrences; a new account does not inherit pre-join history. Selected groups are explicit. Removing a member never converts a group into Family. Disable access immediately on deactivation, including search, counts, alerts, cached views and exports.
- A parent may mark an item **Visible to family** without blocking everyone’s time: e.g. a recital open to all with only one performer. Default Family to everyone attending, then allow an explicit attendee subset. A parent who merely creates a child’s appointment is not automatically booked.
- A private parent can share busy time with other parents without revealing details. Never expose a hidden title, location, note, attendee roster or identifying link through a conflict, notification, export or search result.

## 04 · Requests and approvals

### A child’s two actions

**Save for me** creates a personal event immediately. **Ask to share** works on that event or on a new idea. The child gives a date, duration, optional notes, a preferred audience and whether a ride is needed. A request can say “Everyone” or suggest people from permitted household display names; it does not invite anyone or let the child browse their schedules.

### A parent’s review

1. **Requests** appears in Calendar, on the parent dashboard and in the inbox. Sort by scheduled time, put overdue decisions first and show the requester, requested audience, transport and conflicts. Keep requests separate from paid-chore approvals.
2. Choose **Approve**, **Edit & approve**, **Suggest a change**, or **Decline**. Show who will see it, who is busy, any changed times and the intended screen label. Suggesting returns the proposal for the child to revise; no public event exists yet.
3. On approval, revalidate the people, permissions, source version and conflicts. The requester stays included. Publish once, acknowledge the child and notify only eligible recipients. A second parent sees the outcome, not another event.

### State and ownership

- New idea → pending → approved, declined, withdrawn, returned for changes or expired. Returned ideas can be revised and resubmitted. Expire undecided proposals when their start passes; keep them out of the family agenda. A queue remains available even if push is off.
- For a personal event, keep its original time and reminders active during review. Approval **promotes the same event** and transfers shared editing to parents. Preview the exact fields to be published. Separate personal notes and links from the public description; share them only if explicitly selected. Keep individual reminders and all draft history private. Declining or withdrawing leaves the original alone. A new idea creates one event only on approval.
- A revision replaces the pending snapshot, invalidates an open review and requires a fresh decision. A series request names the scope; approving one date detaches exactly that occurrence. An approved child can later **Request a change** or cancellation; the shared plan remains until a parent acts.
- Decision notes remain between requester and parents. No other invitee receives the rejection reason or earlier draft. Notify both sides of substantial edits, not every keystroke.

## 05 · Creating and repeating events

### Fast entry, with details when needed

Tap a blank date, drag a time range or choose **Add event**. Start with title, start/end, people and calendar. Default to the selected time and 60 minutes; a blank month cell offers an all-day switch. The child default is personal. A parent choosing from one child’s day sees that child preselected, not the entire household.

Expand for place, directions or meeting link, plain-text notes, tags, event color, time zone, availability, responses, travel, reminder rules, school link and display label. Preview the audience again after a change. Support duplicate, templates, move, resize, a confirmation for destructive changes, immediate undo and a 30-day recoverable trash for authorized organizers. Duplicate copies no replies, decisions, delivery history or external identifiers.

### Recurrence contract

- Timed, all-day, overnight and multi-day events. Daily, weekdays, weekly on chosen days, every N weeks, monthly by date or ordinal weekday, last weekday, yearly and custom intervals. End never, on a local date inclusive, or after N valid occurrences. Allow skipped dates and extra dates. Preview the next five dates and any warnings.
- Edit, move, cancel or restore **This event**, **This and following**, or **Entire series**. Preserve past history. Show affected exceptions and paused reminders before replacing future dates. A move across a month boundary must appear once in its destination and disappear from the original day.
- Use real calendar months, not 30-day increments. A rule for the 31st skips short months unless “last day” was chosen. February 29 recurs in leap years unless the user selects an explicit alternative.
- Default to the household’s IANA zone; retain each event’s zone and local time across daylight changes. Show a second local time when travelling. Reject nonexistent one-off times with a valid alternative; ask which offset for an ambiguous time. Repeats skip nonexistent times and use the first ambiguous instant unless overridden. Show this in preview.

**Responses:** required or optional invitation, Going, Maybe, Can’t go and a proposed new time. Parents control required child commitments. A child’s request to miss a required activity does not silently free the slot.

## 06 · Conflicts and finding a time

**Check as the organizer picks people and times, not after everyone is invited.** Highlight the person and the affected portion of the timeline. Give a textual reason and tap-to-apply alternatives. Calendar filters never change the availability calculation.

### What blocks time

| Signal | Scheduling behavior |
| --- | --- |
| Confirmed, busy, required participant | Block their interval, including that person’s travel or setup buffer. Check the same vehicle or room if reserved. |
| Optional, maybe, tentative, preferred hours | Warn separately; prefer clear times. A confirmed optional attendee who accepts becomes busy. |
| Free, declined, canceled, unapproved | No block. A personal event under review still blocks its original owner. |
| All-day, record, task or birthday | Informational by default. Allow an all-day vacation to be marked busy. No invented appointment time for a chore. |
| Private or incomplete | Return “Busy” only where free/busy sharing permits; otherwise “Availability unknown.” Never treat missing data as free. |

### Find a time

1. Choose required people, optional guests, duration, date window, earliest/latest, preferred days and any driver, room or shared car. Default search: next 14 days, 15-minute steps, household waking hours. Availability patterns can differ by weekday; allow one-day overrides and time off.
2. Expand actual occurrences, exceptions and travel in their own zones. Intersect required calendars and resources, exclude the occurrence being edited, then rank by fewest optional clashes, least travel pressure and closest start. Offer three distinct choices. If none fit, identify the constraint and offer to widen the range. Unknown availability cannot earn an all-clear.
3. Compare half-open intervals: a 4:00 finish meets a 4:00 start unless a buffer intervenes. For repeats, preview the first 90 days or 100 occurrences, whichever comes first. Show the checked-through date and recheck the rolling horizon daily. Flag new conflicts once.
4. Recheck on save and approval. A changed conflict requires another decision. An authorized organizer can acknowledge an overlap; permissions and invalid data cannot be overridden. A child can keep a personal clash, never override another person’s time. A parent can schedule just drop-off and pickup legs for a driver.

## 07 · Homeschool in both directions

### Calendar → Attendance

Choose **Homeschool · Show on Attendance** on a new or existing event. This is a real switch, not a match on text. Default to the attending children; allow an explicit subset, optional subjects and a per-occurrence exception. Require at least one participating student. A full-family event may be a school activity for just two children.

- A parent with Calendar and Homeschool management access sets or changes the link. A child can suggest a school activity, never attach it to the official record. A normal title or free-form tag cannot bypass review.
- On each affected child’s attendance grid, show a distinct **Planned** indicator. The day panel lists times and titles separately from recorded subjects. Choose a plan to view or edit the exact occurrence in Calendar, then return to the same student, month, day and scroll position. Prompt before leaving unsaved attendance work.
- Moving, untagging or canceling updates the planned marker only. For overnight trips use the household dates actually touched, with an exclusive midnight end. If a link is restricted, reject an edit that would change its students or schedule until a qualified parent acts.

### Attendance → Calendar

Turn **Attendance** on for non-blocking summaries by child and subject. Distinguish mixed present/absent days using labels and existing colors. Missing means **not recorded**, not absent. Include no grades or notes. Select a summary to open the existing editor for that child and day. Add, correct or remove a record there, preserve untouched comments and subjects, then return to the same Calendar view with refreshed summaries. **Add school event** preselects that student and date.

**A plan never awards attendance.** From a planned item, **Record attendance** opens the normal editor with suggested subjects; preserve existing values, require an explicit save and keep ordinary report, copy-day and Discovery Lab behavior. A planned field trip with three subjects is zero days until recorded, then at most one distinct present day per child.

Both modules must authorize each cross-link. Calendar off leaves Attendance working alone. Homeschool off hides summaries and school metadata but leaves authorized ordinary events intact. Keep view-only links usable separately from disabled day-edit buttons. Extend the existing `?attendance=` route with a validated child selection; match it in native navigation. Never fall back to writing the first child’s record.

## 08 · Chores and other modules

### Chores are an optional layer, not copied appointments

- **Chores** shows a compact count per day. Expand to see child, task, due/expiry, assigned, awaiting review or completed state. Collapse routine items on crowded days. Hide completed by default and offer **Show completed**. A child sees only their own eligible work and permitted shared work. Parents see their children and only their own private parent tasks.
- A shared job is one item with eligible people, not several obligations. A rotation shows the calculated assignee. Use the existing due date for a cooldown, not a fresh event on every day it remains eligible. Label future assignments that depend on a completion as projections. Never predict a completion to fill a calendar.
- Open the actual chore, day or review flow with context. Calendar reads cannot advance rotation, submit, approve, pay or modify a task. **Reserve time** may create a linked busy block on request, never mark completion. If the task moves or disappears, flag the reservation for review; do not silently move a person’s time.

### Useful connections, with limits

| Area | Calendar behavior |
| --- | --- |
| Home and inbox | Next three events, next ride, conflict count and parent requests. Tap for the exact item. Keep the child’s next event reachable when Chores is off. |
| Discovery Lab | Schedule a permitted activity with a link back. Completion continues through its existing attendance process; do not create a second attendance entry or completion event. |
| Family Tree | Optional parent-only birthdays and anniversaries from precise, permitted month/day facts. Never guess a missing day. Publishing a separate family birthday requires deliberate confirmation; no age, genealogy or notes by default. |
| Recipes | A meal event may reference a recipe the organizer owns. Others see the chosen meal title, not a private recipe or its ingredients. No assumption of an existing meal-planning engine. |
| Money, support and admin | No amounts, balances, tickets or account details on a shared calendar. Parents can create an ordinary private reminder themselves. |

Each source enforces its own access on read and on opening. If a module is unavailable, show the rest of the calendar and a scoped retry, not an apparently empty month.

## 09 · Reminders and notifications

**A reminder is not an invitation.** A parent can follow a child’s events or get a pickup alert without appearing busy for the whole activity. Each permitted recipient controls their own channels. No reminder grants visibility to an event.

### Defaults and overrides

- In-app inbox on; browser and native push separately opt-in where configured. Default timed reminder: 15 minutes before. All-day: 6 pm on the previous household day. Offer None, at start, minutes, hours, days, weeks, a specific local time and **Time to leave** relative to the travel buffer. Up to five rules per person per occurrence.
- Personal defaults → category or saved template → series → occurrence. An explicit **None** wins. A parent can configure supervised child defaults, never force a device permission or override a recipient’s mute. Personal snooze: 5, 10, 30 minutes or a custom time before expiry. Dismiss and mute this series remain personal.
- Separate switches for invitations, upcoming reminders, request decisions, changes, cancellations, conflict alerts and optional morning or weekly digests. Default quiet hours 9 pm–7 am in the household zone; cross-midnight windows supported. Defer push only if still useful; expire passed reminders rather than sending a morning backlog. Never silence the visible parent queue.
- Show a preview of the next alert and channel state: permission denied, push unavailable, quiet until a time, or inbox only. Wall chimes are opt-in per display, independent of personal devices. No SMS or email dependency for launch.

### Reliability and privacy

On changes, recalculate future reminders, suppress obsolete delivery attempts and send one change notice to affected people. Do not replay reminder offsets already delivered after a cosmetic edit. A removed attendee gets at most a generic removal notice, without a stale link or retained event details. Notifications must recheck access on list, count, open and send.

Use a generic lock-screen message. Resolve an inbox ID to the authorized occurrence or request after login, even on cold start. Never open an arbitrary provider URL. Catch up after restart and distinguish queued, provider-accepted and seen. A disconnected phone cannot guarantee an exact alarm.

**Current code needs changes:** `notification_preferences.py` only accepts Chores. Add Calendar keys and validators without altering chore defaults. In `nativePushController.ts`, replace the loop enabling every configured module with explicit channel consent. In `relatedTab.ts`, retain validated occurrence context, not just the tab. Browser push must not forward private event text.

## 10 · A permanent family display

### Two entry points, one readable layout

**Full screen** in the app or website hides the shell, menus and editor. Temporary focus mode uses the signed-in person’s permitted view and explains that it is personal. **Pair a display** is the safe choice for a shared tablet or Linux box. A paired device has no parent session, inbox or writable account behind an Exit button.

| Preset | Across-the-room layout |
| --- | --- |
| Today | Large date and live clock, Now and Next, the remaining agenda and an optional small chore strip. Move finished items out of the way. |
| Week | Today highlighted, seven labeled columns or stacked days in portrait. Keep all-day plans separate; emphasize the next ride. |
| Month | The actual month, today ring, short titles, readable counts. Rotate excess items within a day rather than shrinking text. |

Hide controls after inactivity. Tap or use arrows to navigate; return to the current date after two minutes idle. Save view, orientation, font scale, people, permitted layers, day/night theme, sleep schedule and optional rotation per display. Respect reduced motion. Roll over at household midnight, across DST and after waking.

### Pairing and operation

1. Open `/chore/calendar/display` in a dedicated, unprivileged Chromium kiosk profile or choose Display on a signed-out tablet. Show a short-lived code and QR. A managing parent confirms the matching code and device name on their own authenticated phone, previews the exact result and approves. No token in a URL.
2. Default to approved family titles and times only. Allow a safer replacement label or hide the event. Selected events require explicit publication of a separate safe label. Personal events, requests, attendee details, addresses, notes, attendance and financial data never enter the feed. A parent may enable aggregate chore counts without task contents.
3. Refresh every 30 seconds with jitter. Measure from the last authorized response: mark stale at 90 seconds and clear at five minutes, immediately on denial. Blank on suspend; after wake or browser restore, revalidate before first display. No feed on disk. Revoked devices return to pairing.
4. Provide a Linux autostart and crash-restart runbook. OS kiosk mode handles reboot; browser fullscreen needs a user gesture. Reacquire wake lock when visible or use managed power settings. Native uses keep-awake only while displaying.

## 11 · Portability and offline behavior

### Share a schedule without sharing an account

- Print or save a clean day, week, month or agenda using the active filters. Show the range, time zone and member legend; paginate long days rather than clipping. Preview exactly what will leave the app. Omit private notes, attendance records, addresses and other modules’ fields by default. School reports remain in Homeschool.
- Include one-time **iCalendar (.ics) import and export** on web and native via file picker and share sheet. A managing parent can import into their own calendar, review and then publish selected items. Children may export only their own personal plans when allowed by a parent. Display clients never export.
- Import previews dates, zone, repeats, exceptions, duplicates and conflicts before saving. Unknown zones require a choice. Limit files to 2 MiB and 1,000 components, bound parsing and expansion, reject malformed or unsupported rules visibly and offer a summary of skipped items. Do not follow links, fetch attachments, process invitations, import alarms or contact attendees automatically.
- Match by household, importer, source, UID and original occurrence, not title. Reimport offers skip or reviewed update; never overwrite another member’s event. Export stable UIDs, local zones, exclusive all-day ends, exceptions and cancellations where supported. Warn that a downloaded file cannot be revoked. No public child feeds.

### Connectivity

While a signed-in screen remains open, retain the last authorized range in memory only, label it stale and preserve unsaved form text on transient errors. Disable final saves, approvals and conflict assurances offline. On reconnect, reload grants and versions, show changes, then retry with the same operation key. Discard personal state on sign-out, session loss or household switch. Do not queue invisible offline writes.

### Extensions after the complete household release

Add opt-in read-only provider calendars before two-way sync. Each connection needs explicit scopes, encrypted credentials, revocation, per-source visibility and busy settings, deletion reconciliation and a stale-source warning. Later support Google, Microsoft and CalDAV where provider capabilities permit. Handle conflicting edits with a review screen. Never merge by name or synchronize children to an external provider by default. Remote subscriptions require a separate outbound security review.

## 12 · Fit with the existing app

**Baseline:** `fantasticsquirrel/Chores` at `3ba5f12` uses FastAPI, SQLAlchemy, Alembic and SQLite, a React/Vite web app, Expo/React Native and a shared TypeScript client. Keep these. Add one module, not a second app or a replacement for Homeschool. Follow the [architecture standards](../architecture-and-change-standards.md) and [module guide](../standard-module-creation-guide.md).

### Registration and access

- Add `calendar` to `packages/family-api/module-contract.json`: all three role defaults true, web `/calendar`, mobile `calendar`, navigation and dashboard on both. Register only with working routes, guards and cards. Wire `backend/app/modules.py`, `services/modules.py`, both `src/modules/registry.ts` files and the admin module/access screens. Implement user defaults separately from household activation.
- Use the existing catalog plus explicit household opt-in, like Discovery Lab. Seed existing households off during migration, expose **Enable Calendar** to admins at release, and require explicit activation for new households too. Missing rows must deny in both effective access and admin status. Preserve existing overrides and data on disable. A corrupt manage grant never overrides role or object rules.
- `backend/app/api/children.py` is Chores-gated. Add a minimal, Calendar-scoped member picker rather than granting Chores access. Return opaque member IDs, display names or aliases and accents, not emails or unrelated account fields. Child suggestions use only allowed names. No child account is required to schedule a child profile.

### Clients and server

Mount `backend/app/api/calendar.py` in `backend/app/main.py`; keep scoped logic in `backend/app/services/calendar/` and models/schemas in their domain packages. Add shared models and endpoint methods under `packages/family-api/src/`. Preserve web cookie/CSRF and native transport boundaries.

In `frontend/src/App.tsx`, add a guarded shared route outside parent-only navigation; replace the `/child/calendar` unavailable page with a guarded redirect. Keep `/chore/` as the deployed base. Wire `mobile/src/AppShell.tsx`, navigation types and both roles. Fix the no-Chores early return in `navigation/tabs.ts` and the Chores-only inbox registration; Calendar and inbox must work independently. Keep UI under each client’s `features/calendar`. Give the paired display a separate bootstrap, credential and feed.

## 13 · Data model and safe writes

**Proposed schema.** Use additive Alembic revisions after the actual head (inspected: `20261213_0034`). Keep one household event and derive personal views. Every protected relation carries household scope; use composite foreign keys or equivalent enforced checks, never a naked user-supplied ID.

| Records | Ownership and invariants |
| --- | --- |
| Members and resources | A typed identity points to a parent User or a Child profile, never both. Resolve a child login through `User.child_id`. Store display alias, color, active membership windows, availability exceptions and optional shared resources. |
| Events and people | Opaque ID, household, creator, organizer, visibility, title, notes, place, status, busy mode, revision and deletion state. Store selected viewers separately from attendees, optional guests, drivers and authorized followers. Keep per-person private fields, responses and transport intervals separate. |
| Time and recurrence | Timed: local start, IANA zone, offset choice, duration and indexed UTC bounds. All-day: date pair, end exclusive. Validated rule fields, extra dates, original occurrence key, overrides and cancellation tombstones. Index series bounds and moved exceptions by destination. |
| Requests and links | Immutable proposal versions, optional source event/version, actor, decision and unique published result. Typed school child/subject links, source references and resource reservations. No copies of attendance or chore state. |
| Preferences and alerts | Named filters, per-user rules, delivery schedule, occurrence and rule revision, channel state, snooze, idempotency records, audit metadata. Reuse notification and delivery rows. |
| Screens | Pairing challenges, device grant, policy version, allowed display labels, hashed rotating secret, last contact and revocation. No account session. |

### Integrity rules

Index household plus time, member plus event, pending state plus start, and reminder state plus due time. Expand only a requested window including earlier events that overlap it. An instance keeps its original local start as identity even when moved. A future split ends the old series, creates a linked successor and migrates mapped exceptions and alarms atomically; unresolved exceptions require review.

Serialize competing decisions with a short conditional write, then validate current scope, revision and conflicts inside the transaction. SQLite must not rely on row locks it does not implement. Commit publication, decision, notifications and audit together. Accept an idempotency key scoped to actor and action; replay the same result only after fresh authorization. No network calls during a write.

## 14 · API and background work

### Proposed contracts under `/chore-api/calendar`

| Operation | Contract |
| --- | --- |
| `GET /members`, `/views`, `/range` | Start-inclusive, end-exclusive window, zone and authorized filters. Return typed occurrences, separate source summaries, allowed actions, coverage and cursor. Maximum 62 days per range; page at 500 items. |
| `GET /search`, `/events/{id}` | Permission-filtered search with cursor; fetch occurrence detail by stable original key. Never send hidden fields for client filtering. |
| `POST /events`, `PATCH /events/{id}` | Validated inputs, expected revision, occurrence scope and operation key. Explicit cancel, restore and RSVP actions. Return affected dates and new version. |
| `POST /availability` | Read-only preview with view guard, CSRF, audience limits and rate limits. Return authorized clashes, unknowns, alternatives and a checked horizon. Child queries limited to self. |
| `/requests`, `/requests/{id}/decision` | Scoped queue, submit, revise, withdraw and decide. Check proposal and event versions; one winning decision. |
| `/reminders`, `/resources`, `/views`, `/imports`, `/exports` | Separate personal preference, parent management and file permissions. Require preview confirmation to commit an import. |
| `/displays` and separate `/display/*` | Parent management versus device initiation, poll, exchange and read-only feed. Never accept device credentials on account endpoints. |

Use the existing session and CSRF policy, explicit role and module guards, household scope from the actor and object checks. Distinguish invalid inputs, stale versions/conflicts (409), disabled access (403) and opaque missing objects (404). No raw external return URLs. Retry partial ranges explicitly; never report free time or a complete display from truncated data.

### Workers

The existing chore scheduler runs every five minutes and the push worker every minute. Add a separate indexed, minute-level Calendar due pass without accelerating chore scans. Materialize a rolling 45-day trigger window by **delivery time**, also considering long leads. Refresh on edits and nightly. Claim bounded batches with leases, unique logical reminder keys and retry backoff. Recheck event, membership, suppression, channel and expiry at enqueue and before provider I/O. Monitor oldest due age, retries, expired rows and redacted failure counts. Keep browser and native workers; never promise exactly-once provider delivery.

## 15 · Build order and exit criteria

Each row is a reviewable change on the same feature branch. Write the failing behavior test first, then implement the smallest complete change across server, shared contracts and both clients. Keep the module unavailable to real households until its release gates pass.

| Step | Work and evidence required to move on |
| --- | --- |
| 1 · Guardrails | Freeze existing role, child, attendance, chore, push and deep-link behavior in tests. Prove time-zone and recurrence choices against edge fixtures; check dependency licenses, Expo and web compatibility. Prepare synthetic households. |
| 2 · One usable event | Add the scoped schema, grants, minimal roster and range API. Wire manifest, routes, navigation and dashboard cards together. A parent creates a selected event on web; the right child sees it on native, a sibling cannot. |
| 3 · Everyday calendar | Deliver Day, Week, Month, Agenda, filters, saved views, search, editor, RSVP, recurrence, exceptions, templates, print, undo and accessible alternatives. Resolve concurrent changes without overwriting. |
| 4 · Family scheduling | Add child personal events, proposals and review, required/optional availability, ranked suggestions, driver legs and shared resources. Demonstrate two-parent approval races, hidden conflicts and correct recurrence scope. |
| 5 · Existing modules | Add attendance projection and editing round trip, chore projection and handoff, Discovery activity links, parent-only family dates and owner-only recipe links. Compare source results and verify no side effects. |
| 6 · Notifications | Deliver reminder settings, triggers, inbox and authorized deep links, browser and native push, snooze, quiet hours and cancellation invalidation. Test restart, delivery lag and disabled Chores. |
| 7 · Display | Deliver all three full-screen presets on web and native, pairing, redaction, revocation, overnight operation and a Linux kiosk runbook. Verify cold boot, network drop and source removal. |
| 8 · Portability and pilot | Add bounded .ics exchange. Finish accessibility, migration rehearsal, dependency audit, load and device checks. Enable for a single consenting test household before wider opt-in. |

**First milestone:** create an event once, see it from the correct accounts on both platforms, and prove that a sibling cannot retrieve it. **Definition of complete:** all eight steps and the acceptance checks pass. A prototype, a web-only screen or an untested notification path cannot close the work.

## 16 · Acceptance scenarios

Use two unrelated test households, two parents, two children, a child profile without a login, a view-only account and a paired display. Run both directions between web and native. Assert the server response, not just what the UI hides.

| Test | Required outcome |
| --- | --- |
| A · Audience | Parent sees all children. Child A’s own item is absent from B’s range, detail, search, counts, alerts, export and wall feed. A family event appears once for everyone. Selected adults retain privacy. |
| B · Filters | Choose A and B, then Together. Check a family plan, a shared job, one-child plans and tags. Turn either layer off without affecting the other. A removed selection never widens scope. |
| C · Requests | Two parents approve concurrently, one retries: one event and one set of notices. No personal notes, links or reminders leak. Decline preserves the original. Stale proposals fail. |
| D · Availability | Hide one calendar, overlap a child or pickup driver and see a warning. Different people do not conflict. Test touching ends, buffers, a shared car, unknown time, exceptions and a new conflict between preview and save. |
| E · Dates | Test both DST transitions in America/Chicago, a trip across zones, midnight ends, leap day, the 31st, six-row months and a moved exception. Edit following dates without moving history. |
| F · School | Link two of three children. Move and untag from Attendance without changing totals or reports. Correct one subject from Calendar and return to the right child. Preserve comments, grades and other Discovery records. |
| G · Chores | Compare shared, rotating, expiring, parent-owned and cooldown fixtures to Chores. No false repeats, financial details, state writes or duplicate reminders. |
| H · Alerts | Test Chores-only and Calendar-only consent, denied push, cold-start links, quiet hours, snooze, retry, edit, removal, account switch and disable after enqueue. Inspect payloads. |
| I · Screens | Pair, replay code, reboot, go offline, cross midnight and revoke during sleep. No stale first frame, account APIs or private fields. Check all three views in both orientations. |
| J · Recovery | Test concurrent edits, offline retry, cross-household IDs, calendar with Chores off, import round trip, failed migration recovery, screen readers and complete keyboard-only operation. |

## 17 · Release and recovery

### Security and operational gates

- Use a one-use, rate-limited pairing code valid for five minutes and a separate high-entropy device challenge. Confirm matching device and preview on the parent’s signed-in screen. Rotate a scoped credential in a Secure, HttpOnly, SameSite cookie or native secure storage. Expire after 30 days idle. On grant loss, access changes or household disable, deny the next feed request. Check policy before returning a 304. Separate kiosk browser profile; no account cookies, analytics, URL secrets or disk-cached feed.
- Validate input length, zones, rule complexity and per-household quotas. Escape titles and notes; accept safe link schemes, never fetch user-supplied URLs. Protect against forged IDs, recurrence floods, stale decisions, file abuse, CSRF and leaked cache entries. Keep protected responses private and no-store. Log actor, opaque ID, action and outcome, never child details, tokens or push contents.
- Prove a 42-day busy month with 12 members, 2,000 visible occurrences and 500 chore definitions on representative hardware. Target p95 first-page API under 500 ms, useful view under two seconds and healthy due-to-queue lag under two minutes. These are targets, not measurements. Batch source reads; reject a person × day query loop.

### Verification and launch

Use a disposable database, never live family records. Run `npm run modules:validate`, `npm run shared-api:gate`, backend tests and `alembic check`, web lint/tests/build, `npm run mobile:gate`, the strict architecture report, dependency and OWASP checks, and `git diff --check`. Verify each supported client and disabled routes. Save before/after screenshots at phone, desktop, tablet and 1080p wall sizes. Require real-device push and wake tests plus a 24-hour Linux display soak through midnight, reboot and network loss.

Rehearse upgrade and restore on an isolated copy. Back up before approved cutover. Release compatible server changes first, then workers and clients, then opt in. Check older app behavior. Roll back by disabling Calendar, stopping its due pass, suppressing queued alerts, revoking displays and reverting compatible code. Preserve event tables and existing school/chore data. Restore a backup only for a demonstrated integrity failure with reconciliation of later writes. No automatic merge or production rollout.

## 18 · What informed the design

Reviewed first-party product material and technical references on **18 December 2026**. These are design precedents, not a claim that the products implement Family Manager’s permission or approval rules.

| Reference | What to use here |
| --- | --- |
| [Cozi Family Organizer](https://www.cozi.com/feature-overview/) and [calendar FAQ](https://www.cozi.com/faq/) | Person colors and individual filtering make a shared calendar easier to scan. Cozi ties appointment reminders to attendees; separate the pickup parent’s alert from the child’s commitment here. |
| [Google family calendar](https://support.google.com/families/answer/7157782?hl=en) | A recognizable shared calendar and separate notification choices. Add a parent review step rather than letting a child publish directly to the family. |
| [Google Calendar: Find a time](https://support.google.com/calendar/answer/6294878?hl=en) | Compare shared schedules and distinguish required people. Keep the comparison scoped: unavailable data is not evidence that someone is free. |
| [Outlook Scheduling Assistant](https://support.microsoft.com/en-us/outlook/use-the-scheduling-assistant-and-room-finder-for-meetings-in-outlook) | Microsoft’s work-account assistant considers attendees and rooms. Adapt that pattern for drivers, children and a shared car, with the parent choosing the final slot. |
| [Skylight Calendar](https://myskylight.com/products/skylight-calendar/) and [reminder settings](https://skylight.zendesk.com/hc/en-us/articles/36836043247131-Reminders-Settings) | Day, week and month views, orientation choices and optional chimes. Unlike an editable shared touchscreen, use an explicitly limited household feed on unattended screens. |

### Implementation references

- [RFC 5545 · iCalendar](https://www.rfc-editor.org/rfc/rfc5545.txt): date-only end boundaries, recurrence rules, exceptions and stable identification of a moved occurrence. Use a strict, tested subset rather than inventing a second date engine in each client.
- [RFC 8628 · Device Authorization Grant](https://www.rfc-editor.org/rfc/rfc8628.txt): pattern for short-lived codes, verification on another device and rate-limited polling. The proposed display is not a general OAuth client.
- [MDN · Screen Wake Lock](https://developer.mozilla.org/en-US/docs/Web/API/Screen_Wake_Lock_API) and [requestFullscreen](https://developer.mozilla.org/en-US/docs/Web/API/Element/requestFullscreen): wake locks can be released and fullscreen requires user activation. A full-time Linux screen must also handle power settings, startup and recovery outside the web page.

**Design boundary:** the offline preview uses sample data. The permission matrix, recurring-event engine, server integrations, real notifications, paired credentials and release checks above are requirements for the production build, not features proved by the preview.
