# SQLite and recovery disposition — 2026-12-09 UTC

**Do not release on an unverified SQLite build.** Two official Ubuntu packages were checked against the upstream WAL-reset fix. The comparison below is reproducible without opening an application database. The positive result applies only to the exact candidate library in an isolated process; target-service verification and an off-host restore remain separate requirements.

## Archive comparison

| Ubuntu archive item (amd64 where applicable) | Noble: `3.45.1-1ubuntu2.12` | Resolute: `3.46.1-9ubuntu0.5` |
|---|---|---|
| Source `.dsc` SHA-256 | `2368527c8f807778206d7862400e8c45521c7a6ba912af910da08b45d39b1274` | `1649fa7d00dbc1160dd0ad4b99a4d98b67fc4773dadf2a2baa232942d5000db1` |
| `libsqlite3-0` `.deb` SHA-256 | `37f8c86a04ede6f07344b78c1d8f49c5af06ceafd74f92f35e9db9275bef9ea4` | `05cc6338ca5a99ade2db5318ec8f49fe806013ae3aad5ef1584bbeca0019bca1` |
| Extracted ELF SHA-256 | `fa6d79b17cd5245e288746e4de641e1b75bae90e56aa6287866030efb55a59ba` | `2c3dd04f2f8b26884b18ca6cbca5831271412f86ba9ec1986520bc18e8ff1b40` |

Verification chain: `gpgv --keyring /usr/share/keyrings/ubuntu-archive-keyring.gpg`
accepted the [Noble](https://snapshot.ubuntu.com/ubuntu/20261209T033000Z/dists/noble-security/InRelease)
and [Resolute](https://snapshot.ubuntu.com/ubuntu/20261209T033000Z/dists/resolute-security/InRelease)
`InRelease` signatures (Ubuntu Archive key `F6ECB3762474EDA9D21B7022871920D1991BC93C`).
These dated snapshot files compared byte-for-byte equal to the inspected live archive indexes' signed release documents.
Verified `main/source/Sources.xz` and `main/binary-amd64/Packages.xz` against the
signed digests, then every `.dsc`, original and Debian tarball, and `.deb` against
the exact package records. `dpkg-source -x` applied each distribution's patch
series; both build rules use `--disable-amalgamation`. Trust here is the signed
Ubuntu **archive** chain; no independent uploader signature is claimed.

- **Noble – absent.** Compared the applied `src/wal.c` with [pristine 3.45.1](https://sqlite.org/src/raw/src/wal.c?ci=version-3.45.1)
  and the [canonical correction](https://sqlite.org/src/info/053bd3930f827156fd67ea4546a36227cffbb6f8bada3b5d1a7cf5f1867ac624).
  The only distribution hunk in `wal.c` is a different page-read fix. The complete
  `walCheckpoint` function is byte-identical to unfixed upstream (7,600 bytes,
  SHA-256 `3438a98e7e838d01a4c5b7f6773b5bbbb47fa2fe85941beafba6a22d80e31b8f`,
  from `static int walCheckpoint(` through its closing brace and newline).
  The upstream generation check before checkpoint writes is absent. This is
  source evidence, not an inference from the SQL version or a bug reproduction.
- **Why the tracker is not a release.** [Ubuntu LP #2171337](https://bugs.launchpad.net/ubuntu/+source/sqlite3/+bug/2171337)
  lists Noble as *Fix Committed*. The proposed `3.45.1-1ubuntu2.10` was superseded;
  the signed Noble updates/security indexes list `.12`, and current Noble proposed
  had no `sqlite3` source or `libsqlite3-0` amd64 entry. Do not downgrade to `.10`
  or treat a newer version suffix as proof of this fix.
- **Resolute – present.** The changelog records the fix in `3.46.1-9ubuntu0.4`.
  Current `.5` still applies patch `0019-Avoid-an-obscure-race-condition-between-a-checkpoint.patch`
  (patch SHA-256 `24c87cda0cf0e47c045a6ade0e935482208ab184d4265fd7770c73e83f7e9aa2`).
  Its Fossil origin is the canonical check-in above; the applied checkpoint function
  verifies the live generation before proceeding. Its runtime still reports **3.46.1**:
  a numeric version cutoff would reject a real backport. See also the [upstream advisory](https://sqlite.org/wal.html#the_wal_reset_bug).

## Pre-deploy check and limits

In a disposable, supported **Resolute amd64 staging image**, use the reviewed
application interpreter and the image's own package manager/runtime. From the
reviewed checkout, run:

```sh
"$STAGING_PYTHON" -I -B ops/sqlite/check_staging_runtime.py &&
  "$STAGING_PYTHON" -I -B ops/sqlite/wal_measure.py
```

The first command takes no arguments and checks only its own process: an
in-memory source ID and the digest of the inode actually mapped. Nonzero means
stop. The exact pin is intentional: a newer package needs a new signed-source
review and digest, not a bypass. The second command is the existing bounded
synthetic application observation. Do not install a cross-suite `.deb` on Noble,
set loader overrides for any service, or use these commands as a substitute for
the target service mapping and independent release review.

Guard verification: the unchanged Noble runtime exited **1** (`known_bad_digest`);
the extracted Resolute runtime exited **0** (`staging_isolated_process_only`).
All nine focused guard regression tests passed.

**What was exercised here:** process-scoped extraction only, not a Resolute OS
deployment. On Noble amd64 with CPython 3.12.3, the verified Resolute ELF was
loaded in a fresh unprivileged process in a network namespace with no external
route. The digest/device/inode were checked inside the same process as the
workload. The existing one-second probe passed: 79 schema tables, 18 successful
writes and 61 reads; zero errors, locks or FK violations, integrity `ok`. No race
reproducer was used. This is neither a load qualification nor a claim about
existing database health. On the same pinned candidate the existing DB/media
backup-and-rehearse test passed on both disposable schema paths (metadata-created
and migrated; **2 passed**). It checked restored integrity, FK consistency, media
checksums and synthetic readbacks. Neither case retrieved an off-host backup.

## Independent recovery hold

A successful backup timer or local restore does not establish off-host custody, retention or decryptability. No synthetic snapshot has yet been restored from an approved off-host location to a separate authorized target in this verification. Keep private host inventories, backup identifiers and recovery-key details out of this repository.

**Next action (release owner):** supply one approved staging rehearsal record
linking a **synthetic-only** off-host snapshot ID and ciphertext checksum to the
authorized isolated restore target, separate-key custodian and disposal owner.
Do not include credentials. Use the existing [recovery sequence](household-release-gates.md#encrypted-off-host-recovery-and-isolated-restore)
there with a source-verified runtime. Until that readback is measured and the
actual proposed service image is separately verified, recovery and rollout are
**HOLD**; Family Tree remains independently gated.
