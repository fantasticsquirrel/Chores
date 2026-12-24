import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import test from "node:test";

const root = new URL("../", import.meta.url);
const mobileRoot = new URL("mobile/", root);
const require = createRequire(import.meta.url);
const manifest = JSON.parse(
  readFileSync(new URL("package.json", mobileRoot), "utf8"),
);
const config = JSON.parse(
  readFileSync(new URL("app.json", mobileRoot), "utf8"),
).expo;
const lock = JSON.parse(
  readFileSync(new URL("package-lock.json", root), "utf8"),
);
const autolinkingRoot = dirname(
  require.resolve("expo-modules-autolinking/package.json", {
    paths: [mobileRoot.pathname],
  }),
);
const { createAutolinkingOptionsLoader } = require(
  join(autolinkingRoot, "build/commands/autolinkingOptions.js"),
);
const { findModulesAsync } = require(
  join(autolinkingRoot, "build/autolinking/findModules.js"),
);
const { resolveModulesAsync } = require(
  join(autolinkingRoot, "build/autolinking/resolveModules.js"),
);

async function resolveNativeModules(platform) {
  const loader = createAutolinkingOptionsLoader({
    platform,
    projectRoot: mobileRoot.pathname,
  });
  const options = await loader.getPlatformOptions(platform);
  const found = await findModulesAsync({
    autolinkingOptions: options,
    appRoot: mobileRoot.pathname,
  });
  return resolveModulesAsync(found, options);
}

test("iOS notification SDK modules remain explicitly installed and locked", () => {
  for (const name of ["expo-notifications", "expo-device", "expo-constants"]) {
    assert.ok(
      manifest.dependencies[name],
      `${name} must be an explicit native dependency`,
    );
    const entry =
      lock.packages[`mobile/node_modules/${name}`] ??
      lock.packages[`node_modules/${name}`];
    assert.ok(entry?.version, `${name} must be resolved in the root lockfile`);
    assert.match(entry.version, /^56\./, `${name} must match Expo SDK 56`);
  }
  assert.ok(config.plugins.includes("./plugins/with-ios-notifications"));
});

test("native notification configuration preserves the exact production identity", () => {
  assert.equal(config.android.package, "com.fantasticsquirrel.familymanager");
  assert.equal(
    config.ios.bundleIdentifier,
    "com.fantasticsquirrel.familymanager",
  );
  assert.equal(
    config.extra.eas.projectId,
    "53bf095d-ad94-4ad4-a619-609c57026257",
  );
});

test("installed workspace autolinker freshly resolves each notification platform", async () => {
  const androidModules = await resolveNativeModules("android");
  const iosModules = await resolveNativeModules("ios");

  assert.ok(
    androidModules.some(
      (module) =>
        module.packageName === "family-direct-alerts" &&
        module.projects.some((project) =>
          project.modules.some(
            (nativeModule) =>
              nativeModule.classifier ===
              "ing.multihost.familymanager.alerts.FamilyDirectAlertsModule",
          ),
        ),
    ),
    "the local direct-alert module must autolink on Android",
  );
  assert.ok(
    !androidModules.some(
      (module) => module.packageName === "expo-notifications",
    ),
    "expo-notifications must be rejected from Android autolinking",
  );
  assert.ok(
    iosModules.some((module) => module.packageName === "expo-notifications"),
    "the explicit iOS Expo Notifications SDK must remain autolinked",
  );
  assert.ok(
    !iosModules.some((module) => module.packageName === "family-direct-alerts"),
    "the Android-only direct-alert module must not leak into iOS autolinking",
  );
});
