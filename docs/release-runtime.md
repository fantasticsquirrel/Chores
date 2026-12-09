# Release runtime locks

The backend release dependency set is locked for CPython 3.11 and 3.12 on Linux x86_64. Other Python versions, operating systems, and CPU architectures are outside this lock's audited runtime gate.

`backend/requirements-runtime.txt` locks and hashes the production dependencies declared by `backend/pyproject.toml`. It does not install the backend project itself. `backend/requirements-build.txt` is a separately audited input containing `setuptools`, `wheel`, and their resolved dependencies. Those build tools are needed because `http-ece==1.2.1` is published only as a source distribution.

## Install

Create a new virtual environment for every release install. Either supported Python minor version may be used:

```bash
python3.11 -m venv .venv-release
source .venv-release/bin/activate
scripts/install-release-runtime.sh
```

The installer refuses a global interpreter and unsupported runtimes. It installs the hashed build-tool lock using wheels only, then installs the hashed runtime lock without build isolation. Both installs use the complete lock files without dependency re-resolution. Binary artifacts are required for every runtime dependency except the explicitly allowed `http-ece` source distribution. It finishes with `pip check`.

The backend code remains imported directly from the checkout; the installer does not perform an editable install or ask pip to resolve the project dependencies again. For example, start the application with the virtual environment's Python while `backend/` is the working directory.

## Generate and check locks

Lock generation is pinned to:

- uv `0.11.16`
- CPython `3.11` resolution
- platform `x86_64-unknown-linux-gnu`
- public PyPI at `https://pypi.org/simple`
- upload cutoff `2026-12-09T00:00:00Z`

The fixed cutoff allows a complete regeneration from the declared inputs without using an existing lock as a constraint. The generator fails if the installed uv version differs.

Regenerate both lock files:

```bash
scripts/generate-release-locks.sh
```

Re-resolve into a temporary directory and compare both results without replacing the checked-in locks:

```bash
scripts/generate-release-locks.sh --check
```

Generation intentionally does not pass `--no-build`: the selected runtime graph contains the source-only `http-ece` release, so enforcing that option would break full regeneration.

To update uv or the cutoff, audit and select the new uv release and cutoff first, then change `UV_VERSION` and/or `EXCLUDE_NEWER` in `scripts/generate-release-locks.sh`. Run the generator, review the complete lock diffs, install into fresh CPython 3.11 and 3.12 Linux x86_64 virtual environments, and run the project's release checks. Keep the cutoff explicit; do not replace it with the current time during routine regeneration.

## Security boundary

Hash enforcement detects artifacts that do not match the reviewed public-PyPI lock. These scripts do not verify a production deployment, package provenance, signatures, or signed builds. Production and signed-build verification must be performed separately.

## Local toolchain verification — 2026-12-09

- The [Node release index](https://nodejs.org/dist/index.json) listed `22.23.5` (npm `10.9.9`) as the latest 22.x patch. The [Node schedule](https://github.com/nodejs/Release/blob/main/schedule.json) lists 22.x maintenance through 2027-04-30. The Linux x64 archive matched its [published checksum](https://nodejs.org/dist/v22.23.5/SHASUMS256.txt). `.nvmrc`, the root engine/lock metadata, CI and all EAS build profiles select this line; review patch releases before the next release.
- [Expo SDK 56](https://docs.expo.dev/versions/v56.0.0/) specifies a Node 20.19.x minimum. Locked RN 0.85.3 and Metro 0.84.5 explicitly accept `^22.13.0`; EAS CLI 20.0.0 accepts `>=20.0.0`. `npm ci`, `expo install --check`, public Expo config, and the EAS CLI's `@expo/eas-json@20.0.0` profile parser passed locally, including Android and iOS for `development`, `apk`, and `production`. This is config compatibility, not a cloud build or device test.
- `scripts/generate-release-locks.sh --check` reproduced both locks. In separate empty Linux x86_64 venvs and download caches, the actual release installer, `pip check`, and importing `app.main` passed on CPython 3.11 and 3.12. `pip-audit==2.10.1 --strict --disable-pip --require-hashes` against both locks reported no known vulnerabilities. This covers 50 runtime and three build-tool entries; it excludes development tools, OS libraries, and deployment state.
- Under Node 22.23.5, the tooling contract suite passed (139 tests), and the shared API gate passed against the locked Python runtime (54 files, 629 tests). The CI browser job invokes the isolated smoke, recipe, homeschool, settings and family-day specs. Configuring the job is not a recorded hosted CI pass.

### npm dependency gate — **PASS (2026-12-09)**

This status covers the npm dependency gate only; it is separate from release acceptance. The baseline tooling results above predate the final lock and are not substitutes for the final-lock evidence below.

Under Node `22.23.5` and npm `10.9.9`, an actual lifecycle-enabled `npm ci` completed, the lock checksum remained `a5694423df6ce59d8bc47ef3226c82f0259bd6dec70a28c83064b2eca63021e0`, and actual `npm ls --all` exited `0`. Three raw audits returned zero findings and exited `0` without exceptions: `npm audit --audit-level=low` (root, including development dependencies), `npm audit --workspace frontend --omit=dev --audit-level=low`, and `npm audit --workspace mobile --omit=dev --audit-level=low`. All 992 registry artifacts resolve exclusively to `registry.npmjs.org` and carry integrity metadata.

The final manifests and lock retain Expo SDK `56.0.24` and React Native `0.85.3`. Web and native use one React `19.2.3`, with `react-dom` and `react-test-renderer` also at `19.2.3`; a real web render passed. Selected updates include React Router `7.18.7`, `ws` `7.5.14` and `8.23.1`, `terser` `5.51.4`, `cross-spawn` `7.1.2`, `glob` `14.0.9`, and `node-forge` `1.4.4`. Normal Expo configuration and Metro's real `glob` consumer path passed, as did web TanStack Query SSR.

For comparison, the old graph had 49 affected root records (one critical, 25 high, 22 moderate, one low; 29 distinct advisory URLs), five web records (one critical, two high, two moderate; 11 URLs), and 22 mobile records (one critical, 12 high, eight moderate, one low; 14 URLs). These counts overlap. One candidate passed all three audits and `npm ls`, but web React DOM 18 and the shared React Query package loaded different React instances. Rendering a provider and a consumer failed. The aligned lock passes that same render. An earlier resolver attempt selected a `19.3.1` test renderer incompatible with the mobile app’s React `19.2.3`; it was not adopted.

Online `expo install --check` passed. On that same lock, 296 mobile unit tests, 541 mobile UI tests, and 629 shared API contract tests passed. The five selected Playwright specs passed all 11 cases using isolated Chromium, a synthetic database, and the locked Python runtime; this includes the parent → child → parent chore journey and homeschool attendance. Jest also discovered a fixture project through a wildcard and produced statement coverage with the updated `glob`. Web lint and the production build passed. After all 43 tests in the four previously failing files passed together, the complete web suite passed **871 of 871 tests across 160 files** on the unchanged lock. The full backend run passed 911 tests (219 warnings).

The full repository tooling rerun passed 142 of 143 tests, including the castle and media-picker checks with their original assertions and time limits. The picker resolves the installed SDK from the mobile workspace, independent of npm hoisting. The remaining `node-forge` browser-VM regression stopped during bundle initialization, before its security assertion, both locally and in the first hosted PR run.

`scripts/forge-browser-compatibility.test.mjs` independently checks both browser distributions loaded through Expo CLI’s actual dependency. Their SHA-256 fingerprints were taken from the registry tarball after verifying its locked SHA-512 integrity; each verified bundle must hash a normal UTF-8 message identically to Node in a fresh browser-like window. All three new checks passed, giving a local tooling result of 145/146 with no skips. Ordinary SHA-256 also passed separately in offline Chromium 144. None of these positive checks replaces the failed security assertion.

**Android packaging (unsigned):** Expo's Android export bundled 939 modules. Hermes produced 7,989,836 bytes (SHA-256 `2ef24fd9557e914de4f5c92b80b657028e80d08a81106bd7373b38f156bd95b6`), with the synthetic API URL and the intended offline SVG embedded. A no-install prebuild succeeded. The Android autolinker found 18 Expo packages and four React Native configurations; duplicate verification reported 22 unique dependencies and zero duplicates.

The locked official `expo@56.0.24` artifact embeds a `57.0.9` template targeting React Native `0.86.0`; its integrity is unchanged from before remediation. As a cross-check, an isolated offline prebuild explicitly used the [official SDK 56 template](https://registry.npmjs.org/expo-template-bare-minimum/-/expo-template-bare-minimum-56.0.38.tgz), `56.0.38` (SHA-256 `51716d0835cb0b3f9787fc72cb68758fa98bf3e09e0bdc05386eb89b74870cb0`, registry SHA-512 verified). It declares Expo `~56.0.24`, RN `0.85.3`, and React `19.2.3`, raised no version mismatch, and generated identical Android file contents for this configuration. No repository template selection changed. Neither prebuild ran Gradle compilation or lint, produced an APK, or tested a physical device. These checks still require a provisioned Android build runner and, separately, a handset.

Zero npm audit findings do not mean zero security risk. Local verification does not substitute for hosted CI, a signed upgrade with physical-device accessibility testing, recovery rehearsal, or production verification. Those remain separate acceptance work; follow the [physical Android upgrade preflight](operations/android-signed-upgrade-preflight-2026-12-09.md), [SQLite runtime verification](operations/sqlite-runtime-and-recovery-2026-12-09.md), and [encrypted off-host recovery runbook](operations/household-release-gates.md#encrypted-off-host-recovery-and-isolated-restore).
