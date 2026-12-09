# Household release and recovery gates

**Status: proposed operator checklist; no gate below is recorded as passed.**
This document defines evidence to collect. It does not authorize production
access, package installation, database/media changes, uploads, module activation,
billing activation, or a release. Do not substitute synthetic results or an
unchecked box for dated, revision-bound evidence from the responsible owner.

## Audit #12 — bounded SQLite/WAL measurement

Run `ops/sqlite/wal_measure.py` once on the reviewed release revision with the
reviewed backend interpreter. The probe creates its own temporary directory,
uses the real application SQLAlchemy schema with fictional histories, runs one
parent approval writer, one child submission writer and one reader, then removes
the fixture. It has no database-path input and overrides inherited production
storage settings before importing application code.

The probe prints its budget before work starts and returns nonzero for any SQL
error/lock, too few samples, a p95 guard miss, a stuck worker, non-WAL mode, or
integrity/foreign-key failure. Preserve both JSON lines with the source revision,
interpreter identity and host class. Do not record household names, row content,
database paths, environment values, or production counts. Its 100 ms read p95
and 750 ms write p95 guards are observational tripwires, not production SLOs or
capacity approval. Disposable schema setup uses `synchronous=OFF` outside the
sample to avoid DDL fsync load; workload connections use and report SQLite's
normal default. A 45-second wall guard covers setup, run, and cleanup. A pass
cannot replace staging load, restore, or device gates.

```bash
PYTHONPATH=backend /var/ralph-projects/chore_tracking/.venv/bin/python \
  ops/sqlite/wal_measure.py
```

Release evidence required: the two JSON records, command exit status, exact
source revision, interpreter version, kernel/host class, and reviewer sign-off.
Current evidence in this document: **none; HOLD**.

## Audits #5 and #12 — service library provenance and recovery

[Dated finding for application revision `74ab98e` (2026-12-09)](sqlite-runtime-and-recovery-2026-12-09.md): a signed-package comparison and staging guard distinguish an unfixed SQLite build from a patched LTS candidate. Target-runtime verification and encrypted off-host recovery remain on **HOLD**.

### Running SQLite provenance and distro backport

Perform this read-only check on an approved service host. It opens no application
database and reads no household rows. Do not dump `/proc/<pid>/environ`, command
arguments containing secrets, open database descriptors, or SQL content.

1. Record the service unit name and release revision from the approved deployment
   record. Resolve the actual main PID and executable, then list only mapped
   SQLite library/module paths and their device/inode identities:

   ```bash
   SERVICE_UNIT='<approved-unit>'
   SERVICE_PID="$(systemctl show --property MainPID --value "$SERVICE_UNIT")"
   test "$SERVICE_PID" -gt 1
   SERVICE_EXE="$(readlink -f "/proc/$SERVICE_PID/exe")"
   stat --format='%n device=%d inode=%i mode=%a uid=%u gid=%g' "$SERVICE_EXE"
   awk '$6 ~ /\/(libsqlite3|_sqlite3)[^/]*\.so/ {print $4, $5, $6, $7}' \
     "/proc/$SERVICE_PID/maps" | sort -u
   # Compare the mapped device/inode with the current file, not just its name.
   stat -L --format='%n device=%Hd:%Ld inode=%i' '<reviewed-sqlite-library-path>'
   # /proc reports device major:minor in hex, stat above in decimal.
   # A (deleted) mapping or mismatched inode does not prove the installed build is running.
   ```

2. Resolve each path to its installed binary package and source package. On the
   current Debian/Ubuntu family this is normally:

   ```bash
   dpkg-query --search '<reviewed-sqlite-library-path>'
   dpkg-query --show --showformat='${binary:Package} ${Version} ${Architecture} source=${Source} source_version=${source:Version}\n' \
     libsqlite3-0
   apt-cache policy libsqlite3-0
   dpkg --verify libsqlite3-0
   ```

   If the mapping is `_sqlite3` rather than a dynamic `libsqlite3`, identify its
   owning Python package as well. If the deployment uses another distro or a
   container, use that image/package manager's equivalent and record the immutable
   image digest. Never infer the loaded artifact solely from a shell's `sqlite3`
   CLI version.

3. Verify the security fix against the exact distro build. Distro backports often
   retain an older upstream SQLite version string, so match the installed binary
   version and source-package version to the vendor security notice/CVE tracker
   and packaged changelog. Record the vendor advisory URL/ID, affected/fixed build
   boundary, repository origin and reviewer conclusion. An upstream version-only
   comparison is insufficient. Unexpected inode/path/package ownership, failed
   package verification, an untrusted repository, or an unresolved advisory is
   **HOLD** and pages the release owner for package/image replacement and a new
   provenance capture.

Evidence must contain only service/release identifiers, paths, device/inode,
ownership/mode, package/source versions, image digest where relevant, advisory
references and checksums. It must not contain household data, SQL, tokens,
cookies, environment values or database descriptor targets.

### Encrypted off-host recovery and isolated restore

Use the existing online database plus Family Tree media recovery implementation;
do not raw-copy a live WAL database. The approved command is
`backend/scripts/family_tree_ops.py backup`, which uses SQLite's online backup
API, integrity/foreign-key checks, immutable object checksums and a package
manifest. It requires an explicit existing database and a **new** private backup
destination. Its current schema must already include the Family Tree recovery
tables. Existing household logical exports are portability products, not full
service recovery backups.

Before a rehearsal, an authorized operator must approve in the change record:

- the source service/revision and maintenance window;
- a new private local backup destination outside web/source trees;
- an encrypted off-host destination, retention class and deletion owner;
- an encryption recipient whose private recovery key is held in a separate
  approved key store, unavailable to the backup destination/service account;
- a separate isolated restore host or namespace, a new scratch destination,
  network restrictions and the people allowed to handle restored content.

Candidate sequence (placeholders have no defaults and must be approved):

1. Create the operator package with the existing CLI. Require exit zero and keep
   its safe aggregate/checksum manifest as evidence. The destination must not
   exist before the command:

   ```bash
   test ! -e "$NEW_PRIVATE_BACKUP_DIR"
   PYTHONPATH=backend "$PYTHON_BIN" backend/scripts/family_tree_ops.py \
     --database "$APP_SQLITE_FILE" backup \
     --destination "$NEW_PRIVATE_BACKUP_DIR" --retention-days 30
   ```
2. Archive the complete package directory and encrypt it with the approved
   organization tool/recipient (for example, an approved `age` recipient). Verify
   ciphertext checksum and decryptability before sending the ciphertext through
   the approved off-host transfer. Never upload plaintext; never store the private
   recovery key beside the ciphertext. No transfer is performed by this document.
3. On the isolated restore host, retrieve ciphertext, verify its checksum, obtain
   the separate key through the approved recovery ceremony, decrypt into a new
   private directory, and verify the package manifest.
4. Run the existing `family_tree_ops.py rehearse` command with the decrypted
   package, a new destination below an approved scratch root, and no production
   credentials/network route. It validates database integrity/foreign keys,
   database/media inventory and every restored object/artifact checksum.

   ```bash
   test ! -e "$NEW_REHEARSAL_DIR"
   PYTHONPATH=backend "$PYTHON_BIN" backend/scripts/family_tree_ops.py \
     rehearse --backup "$DECRYPTED_BACKUP_PACKAGE" \
     --destination "$NEW_REHEARSAL_DIR" --scratch-root "$APPROVED_SCRATCH_ROOT"
   ```
5. Start only an isolated staging application against the restored copy. Run
   authenticated role/module/API readbacks and media retrieval with approved test
   accounts; record aggregates and pass/fail, not household content. Destroy the
   isolated plaintext restore through the approved disposal process after review.

Never point rehearsal at live storage, reuse an existing destination, start a
restored copy on a production network, reconnect provider webhooks, send mail or
push, or activate billing/modules. A successful package verification without the
isolated application readback does not close this gate.

### Proposed recovery objectives and alerts

These targets are **proposals pending service-owner approval and measurement**:

| Objective/signal | Proposed threshold | Alert owner and required action |
|---|---:|---|
| Recovery point objective (RPO) | 24 hours | Operations on-call: warn at 22 hours; at 24 hours page, stop risky releases, repair backup/transfer, and produce a verified point. |
| Recovery time objective (RTO) | 4 hours | Incident commander + operations on-call: start timing at disaster declaration; restore into approved isolation, verify DB/media/application readback, and escalate at 2 hours if the 4-hour target is threatened. |
| Backup/recovery-package failure | Immediate | Operations on-call: quarantine the failed package, retain the previous verified point, investigate safe error codes, rerun only after cause is addressed. |
| Off-host encryption/transfer verification failure | Immediate | Security on-call + operations: do not upload/use the artifact; rotate/reissue material if exposure is suspected and create a fresh encrypted package. |
| Restore rehearsal age | 90 days | Service owner: schedule an isolated rehearsal before release; a stale or failed rehearsal leaves release on HOLD. |

Approval must name alert routes, coverage hours and deputies. Source code alone
does not prove a timer, monitor, off-host transfer, key ceremony, RPO or RTO.

### Signed birth and upgrade evidence lifecycle

Treat every deployed service/artifact lineage as an append-only signed chain:

- **Birth record:** at first approved deployment, record release/source digest,
  build provenance, package/image digests, service executable and loaded SQLite
  device/inode/package provenance, migration head, configuration schema version,
  backup snapshot ID/checksum, test-gate references and signing identity. Exclude
  secrets and household content.
- **Upgrade record:** link the prior signed record digest; record approved change,
  old/new source and artifact digests, old/new migration heads, package/backport
  evidence, pre-change recovery point, post-change provenance/health/staging
  readbacks, rollback window and decision. The release owner and independent
  reviewer sign the final manifest.
- **Supersession/retirement:** never rewrite old records. Append a signed status
  record for superseded, rolled-back, revoked or retired artifacts; retain it
  under the approved audit schedule. A rollback creates another transition rather
  than reviving an old status silently.
- **Verification:** validate signatures and chain links before deployment and in
  periodic audit. Missing/invalid signatures, an unknown signer, a broken link or
  runtime provenance that differs from the signed record is **HOLD**.

Keep signed manifests in the approved append-only evidence store and encrypted
off-host recovery set. A Git tag, filename, CI success, Android version number or
package signature by itself is not this lifecycle record.

## Release checklist #13

Each line needs a dated evidence link, exact source/artifact identity, owner and
independent reviewer. Unchecked or unverified means **HOLD**.

- [ ] Exact-head CI and dependency/security review pass with no open Critical/High
  finding; the SQLite distro backport/provenance evidence above is signed.
- [ ] The bounded synthetic WAL probe passes on the release revision. A separate
  staging concurrency observation has an approved workload and budget; neither
  is represented as production capacity proof.
- [ ] A fresh encrypted off-host recovery point is verified, its separate-key
  ceremony is confirmed, and an isolated staging restore/readback meets the
  approved RPO/RTO evidence requirements.
- [ ] Fresh install and production-copy migration rehearsals pass against the
  exact migration head; rollback/forward-fix ownership and decision deadline are
  written down.
- [ ] Web journeys pass at desktop and mobile widths with role, authorization,
  accessibility, console/network and no-horizontal-overflow evidence.
- [ ] The exact signed Android artifact is installed on at least one approved
  physical phone from a clean install and from the prior supported version.
  Record package/version/signer/source binding, OS/device class, login/session,
  parent and child journeys, offline/reconnect, process death/relaunch, notification
  behavior and upgrade data preservation. Host tests/emulators are not substitutes.
- [ ] A separate TalkBack session on that physical artifact covers launch/login,
  primary navigation, parent approval, child submission, Admin/module controls,
  Family Tree list/graph fallback and error/retry states. Record focus order,
  accessible names/roles/state announcements, touch-target/gesture blockers and
  tester disposition without recording family content.
- [ ] Signed birth/upgrade chain verification passes and the deployment/rollback
  operators acknowledge the exact artifact and evidence bundle.
- [ ] Family Tree receives its own security/privacy/source-completeness, storage,
  capacity, restore, real-device and TalkBack decision. Global catalog activation
  and each household opt-in are explicit, separately audited actions after release.
- [ ] Billing receives a separate provider-policy, product, entitlement, webhook,
  reconciliation, refund, sandbox and controlled-production decision. Billing
  readiness or entitlement state must not activate Family Tree; Family Tree
  readiness must not enable checkout, webhooks or paid enforcement.
- [ ] Post-deploy health, authenticated least-privilege API readbacks, timers,
  backup freshness and rollback signals are observed for the approved window.

### Activation records are separate

The release record may admit dormant code without activating a feature. Maintain
three distinct signed decisions:

1. **Application release:** deploy exact code/schema/artifacts.
2. **Family Tree activation:** after its gates, authorize the global catalog
   change; household admins opt in separately through existing module controls.
3. **Billing activation:** after provider gates, authorize checkout/webhooks and
   paid-entitlement enforcement through their own change record/feature flag.

No one decision implies another. Rollback owners must be able to disable Family
Tree exposure independently of billing, and disable billing/provider ingress
without deleting household data or changing Family Tree grants.
