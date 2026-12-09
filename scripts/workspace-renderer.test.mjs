import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const repositoryRoot = new URL("../", import.meta.url);
const frontendManifestUrl = new URL("frontend/package.json", repositoryRoot);
const mobileManifestUrl = new URL("mobile/package.json", repositoryRoot);

const readPackage = (packagePath) =>
  JSON.parse(readFileSync(packagePath, "utf8"));
const canonicalResolution = (requireFrom, specifier) =>
  realpathSync(requireFrom.resolve(specifier));

function parseVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version);
  assert.ok(match, `Expected a semantic version, received ${version}.`);
  return match.slice(1).map(Number);
}

function compareVersions(left, right) {
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

function supportsVersion(version, range) {
  const candidate = parseVersion(version);
  return range.split("||").some((part) => {
    const match = /^\s*\^(\d+)(?:\.(\d+))?(?:\.(\d+))?\s*$/.exec(part);
    assert.ok(match, `Unsupported React peer range syntax: ${range}.`);
    const minimum = match.slice(1).map((value) => Number(value ?? 0));
    const maximum =
      minimum[0] === 0
        ? minimum[1] === 0
          ? [0, 0, minimum[2] + 1]
          : [0, minimum[1] + 1, 0]
        : [minimum[0] + 1, 0, 0];
    return (
      compareVersions(candidate, minimum) >= 0 &&
      compareVersions(candidate, maximum) < 0
    );
  });
}

function assertReactPeer(packageMetadata, reactVersion) {
  const range = packageMetadata.peerDependencies?.react;
  assert.equal(
    typeof range,
    "string",
    `${packageMetadata.name} must declare a React peer.`,
  );
  assert.ok(
    supportsVersion(reactVersion, range),
    `${packageMetadata.name}@${packageMetadata.version} does not support React ${reactVersion} (${range}).`,
  );
}

test("the frontend renderer and React Query share the frontend React instance", () => {
  const frontendRequire = createRequire(frontendManifestUrl);
  const frontendManifest = readPackage(frontendManifestUrl);
  const reactPath = canonicalResolution(frontendRequire, "react");
  const reactMetadata = readPackage(frontendRequire.resolve("react/package.json"));
  const React = frontendRequire("react");
  const reactDomMetadataPath = frontendRequire.resolve("react-dom/package.json");
  const reactQueryMetadataPath = frontendRequire.resolve(
    "@tanstack/react-query/package.json",
  );

  assert.equal(frontendManifest.dependencies.react, reactMetadata.version);
  for (const packagePath of [reactDomMetadataPath, reactQueryMetadataPath]) {
    const packageRequire = createRequire(packagePath);
    assert.equal(canonicalResolution(packageRequire, "react"), reactPath);
    assert.equal(packageRequire("react"), React);
    assertReactPeer(readPackage(packagePath), reactMetadata.version);
  }

  const { renderToString } = frontendRequire("react-dom/server");
  const { QueryClient, QueryClientProvider, useQueryClient } = frontendRequire(
    "@tanstack/react-query",
  );
  const client = new QueryClient();

  function Consumer() {
    assert.equal(useQueryClient(), client);
    return React.createElement("span", null, "workspace-renderer-ok");
  }

  try {
    const output = renderToString(
      React.createElement(
        QueryClientProvider,
        { client },
        React.createElement(Consumer),
      ),
    );
    assert.match(output, />workspace-renderer-ok<\/span>/);
  } finally {
    client.clear();
  }
});

test("React Native and the mobile test renderer share the mobile React instance", () => {
  const mobileRequire = createRequire(mobileManifestUrl);
  const mobileManifest = readPackage(mobileManifestUrl);
  const reactPath = canonicalResolution(mobileRequire, "react");
  const reactMetadata = readPackage(mobileRequire.resolve("react/package.json"));
  const React = mobileRequire("react");
  const reactNativeMetadataPath = mobileRequire.resolve("react-native/package.json");
  const testRendererMetadataPath = mobileRequire.resolve(
    "react-test-renderer/package.json",
  );

  assert.equal(mobileManifest.dependencies.react, reactMetadata.version);
  assert.equal(
    mobileManifest.dependencies["react-native"],
    readPackage(reactNativeMetadataPath).version,
  );
  assert.equal(
    mobileManifest.devDependencies["react-test-renderer"],
    readPackage(testRendererMetadataPath).version,
  );

  for (const packagePath of [reactNativeMetadataPath, testRendererMetadataPath]) {
    const packageRequire = createRequire(packagePath);
    assert.equal(canonicalResolution(packageRequire, "react"), reactPath);
    assert.equal(packageRequire("react"), React);
    assertReactPeer(readPackage(packagePath), reactMetadata.version);
  }
});
