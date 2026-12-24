# Android direct reminder setup

Current Android builds use `FamilyDirectAlerts`: authenticated snapshot sync,
app-private state, and local inexact alarms. They do not register an Expo token
and do not require Firebase, FCM, Google Play Services, or Google credentials.
Browser Web Push and legacy iOS Expo/APNs delivery are separate paths. The
server's legacy Expo worker remains compatible with already-installed older
Android apps; operators must not use it as the enablement path for a current
Android build.

## Required configuration

- Build with the trusted absolute HTTPS API base, currently
  `https://family.multihost.ing/chore-api`. Native requests reject redirects and
  use only the signed-in native cookie jar.
- Deploy the compatible `/push/direct/snapshot` API before distributing the
  Android build. Keep the existing scheduler and inbox processing running.
- A person must opt in per installation and per module. Android 13+ notification
  permission is requested only after that tap. `NATIVE_PUSH_ENABLED` and Expo
  provider credentials do not enable Android direct reminders.
- The native module creates `family_direct_alerts_v1` and posts its generic
  notifications to that same channel. The server keeps targeting the legacy
  `household` channel only for older Android Expo subscriptions.

An optional operator-hosted UnifiedPush-compatible distributor may provide
faster invalidation wake-ups. Configure it independently and only after direct
sync works. A wake carries no reminder content and merely requests a bounded
authenticated sync. Do not configure a public fallback or an upstream
Firebase bridge; periodic network jobs and foreground sync remain the baseline.

## Rollout and rollback

Roll out the API first, then a same-package, correctly signed APK to a small test
group. Confirm upgrade compatibility, explicit consent, module selection, denial,
offline alarm display, notification tap, reboot, cancellation after reconnect,
logout, and account replacement before widening distribution. Enable an optional
distributor separately.

To roll back, disable the optional distributor first; direct polling and cached
alarms remain independent. If the Android client itself must be rolled back,
distribute a higher-versionCode APK with the same package and signing key. Do not
uninstall as a routine rollback because that erases local state. Server-side
revocation is authoritative after the device reconnects, but cannot retract a
generic cached alert from an offline phone.

## Evidence boundary

Source tests and an APK build are not deployment or device-delivery proof. Record
the API revision, APK hash/package/versionCode/signing-certificate digest, test
account, OS/device, consent state, sync lease, observed notification channel,
offline display time, tap destination, reconnect cancellation, and logout result.
Never include cookies, tokens, private reminder content, or real household data.

See [delivery paths](native-push-delivery.md),
[recovery limitations](mobile-push-recovery.md), and
[APK build and rollout](mobile-apk-build.md).
