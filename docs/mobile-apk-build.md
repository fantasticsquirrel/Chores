# Android APK build and rollout

The supported Android identity is package
`com.fantasticsquirrel.familymanager`, Expo app version `1.0.13`, and Android
`versionCode` 14 at the time of this document. Treat the repository values as
authoritative when they change. Upgrades must use the same package and production
signing key; increment both `mobile/app.json` `expo.version` and
`expo.android.versionCode` for a release.

Android direct reminders require no Firebase project, FCM credential,
`google-services.json`, Google Play Services, or Expo push token. The APK embeds
`EXPO_PUBLIC_API_BASE_URL`; use the trusted absolute HTTPS API base ending in
`/chore-api` and deploy its compatible direct-snapshot API before rollout.

## Build

The configured internal APK profile can be invoked from the repository root:

```bash
npm run mobile:apk
```

For an approved local build host with Java and the Android SDK:

```bash
EXPO_PUBLIC_API_BASE_URL=https://family.multihost.ing/chore-api npm run mobile:apk:local
```

The local output is `builds/family-manager.apk`; do not commit APKs. Run mobile
typecheck/tests and inspect the generated manifest, resolved dependencies, and
bundle to confirm the direct native module is present and Android remote-push
SDK/configuration has not returned. A successful command is build evidence only,
not evidence of signing identity, installation, deployment, or notification
delivery. No build or deployment is claimed here.

## Upgrade, rollout, and rollback

Before distribution, record the APK SHA-256, package, versionName/versionCode,
and signing-certificate SHA-256. Confirm they match the approved installed app:

```bash
adb install -r path/to/family-manager.apk
```

Do not uninstall to bypass an error; uninstalling erases the direct-alert consent,
lease, and other app data. Investigate `INSTALL_FAILED_UPDATE_INCOMPATIBLE`
(signing mismatch), `INSTALL_FAILED_VERSION_DOWNGRADE` (versionCode), and
`INSTALL_FAILED_OLDER_SDK` directly.

Roll out API first, then a small same-signature cohort, then widen only after the
device proof checklist in `native-push-setup.md` passes. Optional self-hosted
distributor support is a separate rollout and rollback. Roll it back without
changing direct sync. Client rollback requires a newly built, same-signature APK
with a higher versionCode; never lower versionCode or silently clear user data.

Keep legacy iOS Expo/APNs build and credential procedures separate. Browser Web
Push is also unrelated to the Android APK. Current Android build instructions
must not introduce provider credentials or activate the legacy Expo switch.
