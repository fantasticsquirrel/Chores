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

### npm dependency gate: **HOLD**

Both CI runtime audits remained red on the unchanged dependency graph. Against the pre-change manifests/lock at `519ac68`, using the same advisory source, frontend had five affected package records (one critical, two high, two moderate; 11 distinct advisory URLs); mobile had 22 (one critical, 12 high, eight moderate, one low; 14 distinct URLs). The package sets, severities and direct advisory IDs matched. npm reported two mobile parent-effect lists differently; that did not remove or add an advisory. These are install-graph findings, not proof every tool executes in the shipped app.

`npm ls --all` also reports invalid `glob`/`zod` ranges at existing override boundaries; install-time artifact verification still passed. The mobile verifier rejected unapproved `cross-spawn` advisory source `1250823`. The frontend graph also includes `react-router`, `react-router-dom`, `terser`, and `ws`. No audit exception, peer check or postinstall admission rule was loosened.

A scratch, lock-only `npm audit fix` without force failed peer resolution (`react-test-renderer@19.3.1` versus Expo-pinned React `19.2.3`). Pinning the renderer to match React and trying bounded in-range leaf updates in isolation removed the critical record, but left both gates red and introduced a vulnerable second `zod` in the mobile tree. That candidate was **not** adopted. Review the frontend router and tool leaves separately; align the Expo parent/override graph in a dedicated dependency change, verify the actual parent consumers, and rerun clean installs and both clients' full gates before admitting a release.
