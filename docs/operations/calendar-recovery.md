# Calendar release recovery

This runbook covers a code fallback from a Calendar-capable release to a
verified older application while retaining the forward-migrated database. It
does not authorize a database downgrade, a production restore, or Calendar
activation.

## Recovery invariants

- When Calendar is globally ON, require the authorized compare-and-set from ON
  to OFF and alert/display suppression in one transaction. If it is already
  globally OFF, never turn it ON merely to turn it OFF: keep producers quiesced
  and independently verify the same suppression and revocation outcomes. The
  older inbox honors `notifications.in_app_visible`; it does not infer
  suppression from the global module flag.
- Preserve Calendar tables and every existing household, school, chore, and
  notification record. Do not stamp Alembic, downgrade, delete newer rows, or
  restore an older backup during a code fallback.
- Use only the trusted owner control to change the global gate. Retain the
  household flags as evidence; do not treat them as authority to reactivate.
- A revoked display needs a fresh pairing. Hidden Calendar notifications,
  invalidated triggers, disabled deliveries, and cleared display credentials
  must not resurrect when current code returns.
- Log counts, states, timings, hashes, and opaque deployment identifiers only.
  Do not log family content, addresses, tokens, device credentials, or push
  payloads.

## Before changing code

1. Assign an incident owner and record the approved fallback build hash, the
   current application hash, database path/device, Alembic revision, and start
   time. Verify the fallback artifact from its recorded manifest on the target
   host; do not build it from an unreviewed working tree.
2. Put user writes into maintenance or stop application workers. Quiesce the
   Calendar due timer and every Calendar producer before touching delivery
   state. Record zero running Calendar jobs and a stable Calendar queue count.
3. Notification delivery may be shared with Chores and other modules. Stop
   Calendar enqueue first, perform suppression, and then either let the shared
   worker drain authorized non-Calendar work or pause it briefly. Never purge a
   shared queue. Confirm both browser-push and native-push Calendar attempts
   have no actionable status before fallback startup.
4. Take a validated fresh SQLite backup using the approved online-backup
   procedure or a quiesced database copy. Hash it, open it read-only on a
   separate process, and require `PRAGMA integrity_check` to return `ok` and
   `PRAGMA foreign_key_check` to return no rows. Record the source revision and
   backup completion time. A file that was merely copied is not a verified
   backup.
5. Verify the fallback server knows the forward migration head and can start
   against a disposable migrated copy. Verify its old static bundle separately.
   An older server that expects an older schema is not a compatible fallback.

## Forward-only code fallback

1. While current code is still available, read the global state through the
   trusted owner control. If Calendar is ON, use the authorized owner mutation
   to switch it OFF and require a compare-and-set transition with expected state
   ON; a stale transition is a stop condition. If Calendar is already OFF, do
   not switch it ON to manufacture an ON→OFF transition. Keep the application,
   producers, and workers quiesced while the equivalent suppression and
   revocation outcomes below are independently verified. If those outcomes
   cannot be demonstrated without that toggle, stop and escalate.
2. If Calendar began ON, require these measured outcomes in the same committed
   transition. If it began OFF, require them as independently verified
   preconditions without changing the global gate:

   - global Calendar is OFF while household flags are unchanged;
   - visible Calendar inbox rows are zero;
   - scheduled, processing, and queued Calendar triggers are zero;
   - pending, retrying, processing, accepted, and receipt-processing Calendar
     delivery attempts are zero for both browser and native channels;
   - active displays and approved pairings are zero, credential and exchange
     hashes are cleared, and non-Calendar notification counts are unchanged.

3. If Calendar began ON and any suppression or revocation statement fails, roll
   back the ON→OFF transaction, keep the app and workers quiesced, and do not
   start the fallback. If it began OFF, leave it OFF, keep everything quiesced,
   and stop and escalate any outcome that cannot be independently demonstrated.
   Global OFF by itself is insufficient for the old inbox.
4. Replace application code and the web bundle with the verified fallback
   artifacts. Do not replace the database. Keep Calendar-specific timers and
   services stopped. If systemd is used, verify the effective `WorkingDirectory`,
   `ExecStart`, `EnvironmentFile`, user, and resolved symlink targets with the
   loaded unit. The unit file location and the executable/static paths can be
   different; hash the paths systemd will actually execute and serve.
5. Start one fallback application worker first. It must pass the production
   startup schema guard at the forward head. If it cannot start, fail closed:
   stop it, leave Calendar OFF and all Calendar workers stopped, retain the
   database, and return to the compatible current server or investigate on a
   copy. Do not stamp or downgrade to make startup pass.
6. With synthetic or approved operational accounts, measure:

   - liveness and readiness succeed within the normal startup budget;
   - normal authentication succeeds and an anonymous data request remains 401;
   - the module list and old navigation contain no Calendar;
   - a Calendar API path returns 404;
   - the authenticated inbox contains no Calendar items while ordinary module
     items remain;
   - an ordinary non-Calendar read and a reversible test write succeed;
   - event/request/display row counts are unchanged from the pre-fallback
     snapshot, and SQLite integrity and foreign-key checks remain clean.

7. Increase fallback workers only after those checks pass. Monitor error rate,
   authentication failures, database locks, non-Calendar queue age, and the
   suppression counts above. Keep the Calendar timer disabled for the entire
   fallback.

## Returning to current code

1. Quiesce fallback writes, verify the current build hash, and confirm the
   database is still at the forward head with clean integrity checks.
2. Start one current worker with Calendar globally OFF. Confirm the fallback-era
   non-Calendar write and all prior Calendar records remain present.
3. Confirm there are still no visible Calendar inbox rows, actionable Calendar
   deliveries, live Calendar triggers, active display credentials, or approved
   pairing tokens.
4. Review every previously enabled household flag with the release owner. A
   stored household flag is historical intent, not approval to resume. After
   release gates and this review pass, the trusted owner may deliberately turn
   the global gate ON. Record the actor, reason, expected prior state, and
   resulting aggregates. This global change creates no new household opt-in but
   can restore effective access for previously opted-in homes. Require fresh
   display pairing and explicitly reviewed notification creation; do not revive
   suppressed work.

## Database restore is a different operation

A database restore is not a code fallback. Consider it only for a demonstrated
integrity failure that cannot be repaired forward. Keep all writers stopped,
retain the damaged database and logs, obtain separate restore approval, verify
the backup offline, inventory every write after the backup point, and prepare a
reconciliation plan before replacement. Restore to a new path first, migrate it
forward with compatible code, run integrity and application checks, and only
then perform an approved cutover. Never silently discard newer family data or
merge databases automatically.

## Evidence and limitations

Retain build/manifest hashes, backup hash, revisions, worker/timer state,
transition audit record, aggregate before/after queries, startup duration,
health responses, and integrity results. The private synthetic rehearsal proves
ASGI behavior, schema compatibility, suppression persistence, and one ordinary
fallback write. It does not prove provider delivery, real-device push, systemd
configuration, production data shape, load, or a live database restore.
