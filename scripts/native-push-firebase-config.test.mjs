import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const root = new URL("../", import.meta.url);
const mobileRoot = new URL("mobile/", root);
const require = createRequire(import.meta.url);
const base = JSON.parse(
  readFileSync(new URL("app.json", mobileRoot), "utf8"),
).expo;

function googleServiceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (["node_modules", ".expo", "build"].includes(entry.name)) return [];
    const path = new URL(
      `${entry.name}${entry.isDirectory() ? "/" : ""}`,
      directory,
    );
    if (entry.isDirectory()) return googleServiceFiles(path);
    return /^(google-services\.json|GoogleService-Info\.plist)$/.test(
      entry.name,
    )
      ? [path.pathname]
      : [];
  });
}

test("Android ignores Google Services configuration under every environment", () => {
  const configure = require("../mobile/app.config.js");
  const previous = process.env.GOOGLE_SERVICES_JSON;
  try {
    for (const value of [undefined, "/definitely/not/google-services.json"]) {
      if (value === undefined) delete process.env.GOOGLE_SERVICES_JSON;
      else process.env.GOOGLE_SERVICES_JSON = value;

      const configured = configure({ config: structuredClone(base) });
      assert.equal(configured.android.googleServicesFile, undefined);
      assert.equal(
        configured.android.package,
        "com.fantasticsquirrel.familymanager",
      );
      assert.deepEqual(configured.plugins, base.plugins);
    }
  } finally {
    if (previous === undefined) delete process.env.GOOGLE_SERVICES_JSON;
    else process.env.GOOGLE_SERVICES_JSON = previous;
  }
});

test("repository mobile configuration contains no Google Services file", () => {
  assert.deepEqual(googleServiceFiles(mobileRoot), []);
});
