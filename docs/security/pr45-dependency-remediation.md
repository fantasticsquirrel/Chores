# PR #45 Dependency Remediation Decision

Date: December 23, 2026

PR #45 uses parent-level npm overrides for two advisories because affected parent ranges exclude upstream fixes. This preserves Expo, React Native, and Node 20 without `--force` or a framework downgrade.

Baseline: the full tree had 17 high affected records from two distinct advisories; mobile `--omit=dev` had 12 high from one; frontend `--omit=dev` had zero.

- [`GHSA-rwwr-mcmf-whxp`](https://github.com/advisories/GHSA-rwwr-mcmf-whxp): `plist` 3.1.1 to 5.0.1, scoped to `simple-plist` 1.3.1 `^3.0.5` in Expo Xcode tooling. It reads XML `.xccurrentversion`; binary uses `bplist-parser`. This path is not proof of device exposure.
- [`GHSA-wp8c-jm64-5g84`](https://github.com/advisories/GHSA-wp8c-jm64-5g84): `parse5` 7.3.0 to 8.1.1, scoped to `jsdom` and `@types/jsdom` `^7` consumers. `entities` 6.0.1 to 9.0.0 is needed only by `parse5`. This is test-only HTML tooling.

Using Node 20.19.4/npm 10.8.2, clean `npm ci` passed both postinstall guards and left the lockfile unchanged. The remediation changed only three lock records; exact registry URLs and integrity values were checked. New full, mobile `--omit=dev`, and frontend `--omit=dev` `npm audit` results were zero at every severity. Strict `scripts/audit-mobile-runtime-dependencies.sh` passed without new waivers. `npm ls --all` still reports only pre-existing invalid `glob` 14.0.9 and `zod` 4.6.7.

Consumer regressions covered XML/binary plists and both jsdoms: document, fragment, entity/non-BMP, location, serialization, and declaration edges. `node --test scripts/*.test.mjs` passed 141. Verification also passed lint; 1,207 frontend tests with two workers; production build matching all 33 approved files; 657 shared tests; 65 Family Tree tests; and `mobile:gate` with typecheck, 373 unit tests, 726 UI tests, and Expo alignment.

Separate hold: strict `pip-audit` for backend Python 3.11 (prior CI) and 3.12 (local) flags only Pillow 13.0.0 [`CVE-2026-137940`](https://github.com/python-pillow/Pillow/security/advisories/GHSA-rr9w-vmjp-9cg9). The app and ReportLab do not directly call `ImageMath`; that is not an exemption. Maintainers identify 13.1.0, unavailable at review. Recheck official stable publication and compatible wheels, raise the lower bound within `<14`, verify ReportLab and strict audits on both Python versions, and require green CI before merge and deploy.

This decision changes no policy or application behavior.
