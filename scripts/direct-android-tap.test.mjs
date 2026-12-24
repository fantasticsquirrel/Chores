import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../mobile/modules/family-direct-alerts/android/src/main/", import.meta.url);
const kotlin = (name) => readFileSync(new URL(`java/ing/multihost/familymanager/alerts/${name}`, root), "utf8");
const coordinator = kotlin("DirectCoordinator.kt");
const receivers = kotlin("DirectReceivers.kt");
const activity = kotlin("DirectOpenActivity.kt");
const jobs = kotlin("DirectJobs.kt");
const manifest = readFileSync(new URL("AndroidManifest.xml", root), "utf8");

test("notification taps use an immutable activity pending intent, never a receiver trampoline", () => {
  assert.match(coordinator, /PendingIntent\.getActivity\([\s\S]*DirectOpenActivity::class\.java/);
  assert.match(coordinator, /FLAG_IMMUTABLE/);
  assert.doesNotMatch(receivers, /startActivity|ACTION_OPEN|notificationOpened/);
  assert.doesNotMatch(coordinator, /const val ACTION_OPEN/);
});

test("the private no-history activity launches the app only after atomic key consumption", () => {
  assert.match(manifest, /android:name="ing\.multihost\.familymanager\.alerts\.DirectOpenActivity"[\s\S]*android:exported="false"[\s\S]*android:noHistory="true"[\s\S]*Theme\.NoDisplay/);
  assert.match(activity, /notificationOpened\(key\)/);
  assert.match(activity, /if \(consumed\) launchApplication\(\)/);
  assert.doesNotMatch(activity, /https?:|setData|parseUri/);
  assert.match(coordinator, /now < snapshot\.validUntilMs[\s\S]*now < shown\.expiresMs/);
  assert.match(coordinator, /consent\.userId == snapshot\.userId[\s\S]*consent\.binding == snapshot\.binding/);
  assert.match(coordinator, /dismissedKeys = \(state\.dismissedKeys \+ key\)/);
});

test("module revocation narrows consent and periodic scheduling preserves an active job", () => {
  assert.match(coordinator, /moduleEnabledAt = operation\.second\.moduleEnabledAt\.filterKeys \{ it in snapshot\.enabled \}/);
  assert.match(coordinator, /snapshot\.copy\(alerts = snapshot\.alerts\.filter \{ it\.module in snapshot\.enabled \}\)/);
  assert.match(jobs, /getPendingJob\(PERIODIC_JOB_ID\) != null\) return true/);
  assert.match(jobs, /getSystemService\(JobScheduler::class\.java\) \?: return false/);
});
