# Patched SQLite application image — synthetic staging only

This candidate keeps the fix inside the Family Manager backend image. It does
not replace a host library, require a cross-distribution package, enable Family
Tree, publish a port or fetch a backup. Its default command is an isolated
rehearsal, not a production launcher. Target: Linux/amd64, CPython 3.12.16.

## Why this build

- [Docker Official Image `python:3.12.16-alpine3.24`](https://github.com/docker-library/python/tree/3d7e95597e56a415d9e4abc0f15877e005d2cb2e/3.12/alpine3.24), immutable amd64 manifest `sha256:a61cbd76a882645de7f91423329fe43a67eed60d7da24f9e5331414bb3618b20`. Its Alpine 3.24 base supplies the package trust keys. No Debian/Ubuntu library is copied into musl.
- Alpine v3.24/main x86_64 `sqlite-libs-3.54.1-r0.apk`, SHA-256 `af2609a06b57442f410b6e49d8037243d6fd4a5d9810449ba29f7f00383217a9`. Offline `apk verify` accepted its signature under the base's trusted keys. The included signing key ending `6165ee59.rsa.pub` has SHA-256 `207e4696d3c05f7cb05966aee557307151f1f00217af4143c1bcaf33b8df733f` (key file). The signed package's source commit is [`ba70cf544af6e6135d2b830c157ac7fabefad956`](https://github.com/alpinelinux/aports/blob/ba70cf544af6e6135d2b830c157ac7fabefad956/main/sqlite/APKBUILD).
- The recipe builds the upstream 3.54.1 autoconf amalgamation: verified its archive against the recipe's SHA-512 and `sqlite3.c` against the [upstream release SHA3-256](https://sqlite.org/releaselog/3_54_1.html) `e2b869d3003b33c942b7dd7063604fbc53553e1b66609570df39b9b7b558ee81`. Static inspection confirmed the generation comparison in `walCheckpoint` from the [canonical correction](https://sqlite.org/src/info/053bd3930f827156). No bug reproduction.
- The extracted ELF SHA-256 is `2a0a9f55c43f4f1d1f6021a951ca02653690264352e7a0ff4d80fbe85da3ecca`. The runtime guard pairs it with the upstream source ID dated `2026-10-16 14:45:20`, check-in `555e07ef33f69a0957d24d8e555b702464a131d6f1607f4c3c1e4551e8e6ca76`. A raw version number, signed archive alone, or a different build of the same version cannot pass.

## Rebuild from a reviewed commit

Use a staging Docker daemon with Linux/amd64 support, an approved public download
path and a clean, disposable workspace. Do not send a working checkout, database,
`.env` or home directory as Docker context. The commands below assume Bash and
the project build prerequisites (CPython 3.12 + pip/setuptools in a build venv).
Acquire the inputs first; later build and run steps have no network access.
Stop if a pinned artifact is unavailable or no longer verifies; never substitute
a floating image, system SQLite, unpinned wheel or untrusted APK.

```bash
set -euo pipefail
umask 077
: "${REV:?Set the exact reviewed Git commit containing this recipe}"
D=$(mktemp -d); C="$D/context"; mkdir "$C"
git archive "$REV" backend/app backend/alembic backend/alembic.ini \
  backend/scripts/family_tree_ops.py backend/requirements-{build,runtime}.txt \
  packages/family-api ops/sqlite/check_staging_runtime.py \
  ops/sqlite/staging/{Dockerfile,rehearse.py} | tar -xf - -C "$C"
base=docker.io/library/python@sha256:a61cbd76a882645de7f91423329fe43a67eed60d7da24f9e5331414bb3618b20
docker pull --platform=linux/amd64 "$base"
apk=sqlite-libs-3.54.1-r0.apk
curl -fsSL "https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/$apk" -o "$C/$apk"
(cd "$C"; echo "af2609a06b57442f410b6e49d8037243d6fd4a5d9810449ba29f7f00383217a9  $apk" | sha256sum -c -)
python3.12 -I -m pip --isolated download --disable-pip-version-check \
  --index-url https://pypi.org/simple --no-cache-dir --require-hashes --no-deps \
  --only-binary=:all: --no-binary=http-ece --no-build-isolation \
  --python-version=3.12 --implementation=cp --abi=cp312 --abi=abi3 \
  --platform=musllinux_1_2_x86_64 --platform=musllinux_1_1_x86_64 \
  -r "$C/backend/requirements-runtime.txt" -r "$C/backend/requirements-build.txt" \
  -d "$C/wheels"
# Only allowlisted source and public materials need to be readable in build layers.
chmod -R a+rX "$C"
```

Build with the CPU-limited classic Docker builder (on a compatible staging
daemon), and use the **resulting image ID**, not a mutable tag, for the test. For
another builder, enforce equivalent resource isolation. Do not use privileged
mode, a Docker socket inside the image, host volumes, published ports or a
registry push. Keep the staging root read-only; only private scratch is writable.

```bash
DOCKER_BUILDKIT=0 docker build --platform=linux/amd64 --network=none --pull=false \
  --cpu-period=100000 --cpu-quota=100000 --memory=768m --memory-swap=768m \
  --iidfile "$D/image-id" -f "$C/ops/sqlite/staging/Dockerfile" "$C"
image=$(cat "$D/image-id")
timeout 120 docker run --rm --pull=never --network=none --read-only \
  --cap-drop=ALL --security-opt=no-new-privileges --pids-limit=64 \
  --cpus=1 --memory=768m --memory-swap=768m --user=65532:65532 \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=384m,mode=1777 "$image"
```

## Observed rehearsal — 2026-12-09

Backend and contracts: `c3f50074e20e18817c12fb94841ba28144c4da7e`.
The tested local image ID was `sha256:c468667cc03a7e5cde9fffa4b24bfe240f0f01979a2d4c92becc32b1a93ded39`;
this is an observed Docker identity, **not** a published registry reference or
a promise of bit-identical rebuild timestamps. All 53 downloaded Python build
and runtime artifacts matched the project locks; offline `pip check` passed.
All 12 runtime-guard tests passed, including rejection of crossed library/source-ID pairs.

Using the run restrictions above, the final image exited **0**: the nonroot
migration process passed its runtime guard and reached Alembic head
`20261209_web_push_lease`. The existing online backup/rehearsal restored a
synthetic DB and one immutable media object into a separate fresh directory;
DB integrity, relationships, migration revision and media checksum verified.
The actual Uvicorn process guarded its own mapped library, opened the **restored**
DB and returned HTTP 200 with database `ok` at `/health/ready` on container
loopback. Scratch was discarded. This is a package, start and local recovery
test, not a deployed service, a fleet-wide image audit, or off-host recovery.

## What this does not authorize

Moving an existing service to an OCI application image changes its storage and
rollback boundary. Before a live change, the release owner must approve a
service topology that keeps **all** processes accessing the DB (API, workers,
scheduled backups and migrations) on a reviewed runtime and coordinates DB/WAL
and immutable media ownership. No mixed-runtime cutover, storage mount, route or
host package change is implied. A local synthetic restore is not an encrypted
off-host recovery point or release approval.

## Companion worker-role rehearsal (no rebuild)

The recorded image contains the application and libraries, but not the timer
entry scripts. Stream **only** the three reviewed scripts and their check into
private tmpfs on the same image. Never substitute a live checkout, `.env`,
database or provider credentials. `REV` must identify the reviewed commit
containing the check and the matching worker source. The check creates its own
fresh database; it takes no database, recipient, role or endpoint argument.

```bash
set -euo pipefail
: "${REV:?Set the exact reviewed commit containing check_worker_roles.py}"
image=sha256:c468667cc03a7e5cde9fffa4b24bfe240f0f01979a2d4c92becc32b1a93ded39
git archive "$REV" ops/sqlite/staging/check_worker_roles.py \
  backend/scripts/{run_notification_scheduler,process_push_deliveries,process_password_reset_mail}.py |
timeout 120 docker run -i --rm --pull=never --network=none --read-only \
  --cap-drop=ALL --security-opt=no-new-privileges --pids-limit=64 \
  --cpus=1 --memory=512m --memory-swap=512m --user=65532:65532 \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777 "$image" \
  /bin/sh -eu -c 'umask 077; d=$(mktemp -d); tar -xf - -C "$d";
    exec /opt/fm/venv/bin/python -I -B "$d/ops/sqlite/staging/check_worker_roles.py"'
```

**Observed 2026-12-09: PASS, exit 0.** The three entry scripts came from
`c7f0c8579cf4d79221819fec99f0503d9d3c0eb4`. Each ran once in its own
nonroot process, passed the mapped-library guard **before** importing the app,
and connected to the same newly migrated fixture DB within its 25-second
deadline. An unsupported argument returned `HOLD`, exit 1.

- **Notification scheduler:** queried the empty fixture and returned no notifications.
- **Push worker:** scanned the real browser queue with zero claims and zero sends. Native delivery remained disabled; no provider delivery or receipt was tested.
- **Mail runner:** ran with batch size 1 and cleanup; password-reset and registration sending remained disabled. Their database cleanup paths completed with zero changes and no MTA invocation.

The six checked notification, subscription and delivery tables remained empty;
integrity, foreign keys and Alembic head were verified before and after each
role sequence (including after each child). No host storage, provider, live
timer or off-host backup was used. This does not test positive delivery paths,
production scheduling, or encrypted off-host recovery.
