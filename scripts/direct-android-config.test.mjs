import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { build } from "esbuild";

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const mobileRoot = join(repositoryRoot, "mobile");
const require = createRequire(import.meta.url);
const appJson = JSON.parse(readFileSync(join(mobileRoot, "app.json"), "utf8"));
const packageJson = JSON.parse(readFileSync(join(mobileRoot, "package.json"), "utf8"));

test("Android excludes Expo remote notifications without changing the iOS plugin", async () => {
  assert.deepEqual(packageJson.expo?.autolinking?.android?.exclude, [
    "expo-notifications",
  ]);
  assert.ok(appJson.expo.plugins.includes("./plugins/with-ios-notifications"));
  assert.ok(!appJson.expo.plugins.includes("expo-notifications"));

  const autolinkingRoot = dirname(
    require.resolve("expo-modules-autolinking/package.json", { paths: [mobileRoot] }),
  );
  const { createAutolinkingOptionsLoader } = require(join(
    autolinkingRoot, "build/commands/autolinkingOptions.js",
  ));
  const { findModulesAsync } = require(join(
    autolinkingRoot, "build/autolinking/findModules.js",
  ));
  const { resolveModulesAsync } = require(join(
    autolinkingRoot, "build/autolinking/resolveModules.js",
  ));
  const loader = createAutolinkingOptionsLoader({
    platform: "android",
    projectRoot: mobileRoot,
  });
  const options = await loader.getPlatformOptions("android");
  const found = await findModulesAsync({ autolinkingOptions: options, appRoot: mobileRoot });
  const modules = await resolveModulesAsync(found, options);
  assert.ok(
    !modules.some((module) => module.packageName === "expo-notifications"),
    "expo-notifications must not be present in resolved Android native modules",
  );
});

test("Android config ignores GOOGLE_SERVICES_JSON and has no Firebase field", () => {
  const previous = process.env.GOOGLE_SERVICES_JSON;
  process.env.GOOGLE_SERVICES_JSON = "/definitely/not/a/firebase-config.json";
  try {
    delete require.cache[require.resolve(join(mobileRoot, "app.config.js"))];
    const configure = require(join(mobileRoot, "app.config.js"));
    const configured = configure({ config: structuredClone(appJson.expo) });
    assert.equal(configured.android.googleServicesFile, undefined);
  } finally {
    if (previous === undefined) delete process.env.GOOGLE_SERVICES_JSON;
    else process.env.GOOGLE_SERVICES_JSON = previous;
  }
});

test("Android-resolved notification shell has no Expo/Firebase remote push code", async () => {
  const result = await build({
    absWorkingDir: mobileRoot,
    bundle: true,
    entryPoints: [join(mobileRoot, "src/features/notifications/lib/useNativePush.android.ts")],
    external: ["react", "react-native", "expo-modules-core", "@family-manager/*"],
    format: "esm",
    logLevel: "silent",
    metafile: true,
    packages: "external",
    platform: "neutral",
    resolveExtensions: [".android.tsx", ".android.ts", ".tsx", ".ts", ".js"],
    write: false,
  });
  const inputs = Object.keys(result.metafile.inputs).join("\n");
  const output = result.outputFiles.map((file) => file.text).join("\n");
  assert.doesNotMatch(inputs, /expo-notifications|firebase|google-services/i);
  assert.doesNotMatch(
    output,
    /getExpoPushTokenAsync|createNativePushSubscription|getNativePushConfig|ExpoPushToken|FCM/i,
  );
});
