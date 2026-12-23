import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after } from 'node:test';

const mobileRequire = createRequire(resolve('mobile/package.json'));
const scratch = mkdtempSync(join(tmpdir(), 'family-parser-consumers-'));

after(() => rmSync(scratch, { recursive: true, force: true }));

function resolveDependency(parentRequire, name) {
  const entry = parentRequire.resolve(name);
  let directory = dirname(entry);

  while (true) {
    const packagePath = join(directory, 'package.json');
    if (existsSync(packagePath)) {
      const packageJson = JSON.parse(readFileSync(packagePath, 'utf8'));
      if (packageJson.name === name) {
        return { entry, packageJson };
      }
    }

    const parentDirectory = dirname(directory);
    if (parentDirectory === directory) {
      throw new Error(`Could not find package metadata for ${name}`);
    }
    directory = parentDirectory;
  }
}

function resolveMobileJestEnvironment() {
  const jestExpo = resolveDependency(mobileRequire, 'jest-expo');
  return resolveDependency(createRequire(jestExpo.entry), 'jest-environment-jsdom');
}

test('xcode-resolved simple-plist uses plist 5 for XML and bplist-parser for binary round trips', () => {
  const expo = resolveDependency(mobileRequire, 'expo');
  const expoRequire = createRequire(expo.entry);
  const configPlugins = resolveDependency(expoRequire, '@expo/config-plugins');
  const xcode = resolveDependency(createRequire(configPlugins.entry), 'xcode');
  const xcodeRequire = createRequire(xcode.entry);
  const simplePlistArtifact = resolveDependency(xcodeRequire, 'simple-plist');
  const simplePlistRequire = createRequire(simplePlistArtifact.entry);
  const plistArtifact = resolveDependency(simplePlistRequire, 'plist');
  const bplistParserArtifact = resolveDependency(simplePlistRequire, 'bplist-parser');
  const simplePlist = xcodeRequire('simple-plist');

  assert.equal(simplePlistArtifact.packageJson.version, '1.3.1');
  assert.equal(plistArtifact.packageJson.version, '5.0.1');
  assert.equal(bplistParserArtifact.packageJson.version, '0.3.1');

  const currentVersionPath = join(scratch, '.xccurrentversion');
  const currentVersion = { _XCCurrentVersionName: 'FamilyModel 2.xcdatamodel' };
  simplePlist.writeFileSync(currentVersionPath, currentVersion);
  assert.match(readFileSync(currentVersionPath, 'utf8'), /<key>_XCCurrentVersionName<\/key>/);
  assert.deepEqual(simplePlist.readFileSync(currentVersionPath), currentVersion);

  const binaryPath = join(scratch, 'fixture.binary.plist');
  const binaryValue = {
    enabled: true,
    members: ['Ada', 'Lin'],
    name: 'Family chores',
  };
  simplePlist.writeBinaryFileSync(binaryPath, binaryValue);
  assert.equal(readFileSync(binaryPath).subarray(0, 8).toString(), 'bplist00');
  assert.deepEqual(simplePlist.readFileSync(binaryPath), binaryValue);
});

function exerciseJsdom(parentRequire, expectedJsdomVersion) {
  const jsdomArtifact = resolveDependency(parentRequire, 'jsdom');
  const jsdomRequire = createRequire(jsdomArtifact.entry);
  const parse5Artifact = resolveDependency(jsdomRequire, 'parse5');
  const { JSDOM } = parentRequire('jsdom');

  assert.equal(jsdomArtifact.packageJson.version, expectedJsdomVersion);
  assert.equal(parse5Artifact.packageJson.version, '8.1.1');

  const dom = new JSDOM(
    '<!doctype html>\n<html><body><main data-title="A &amp; B">Earth &amp; Moon 🚀</main></body></html>',
    { includeNodeLocations: true },
  );
  const main = dom.window.document.querySelector('main');
  assert.equal(main.getAttribute('data-title'), 'A & B');
  assert.equal(main.textContent, 'Earth & Moon 🚀');
  assert.equal(dom.nodeLocation(main).startTag.startLine, 2);
  assert.match(dom.serialize(), /data-title="A &amp; B">Earth &amp; Moon 🚀<\/main>/);

  const fragment = JSDOM.fragment('<p title="A &amp; B">Fragment &#x1F680;</p>');
  assert.equal(fragment.firstElementChild.getAttribute('title'), 'A & B');
  assert.equal(fragment.firstElementChild.textContent, 'Fragment 🚀');
  assert.equal(fragment.firstElementChild.outerHTML, '<p title="A &amp; B">Fragment 🚀</p>');
}

test('frontend jsdom parses and serializes with its own parse5 edge', () => {
  exerciseJsdom(createRequire(resolve('frontend/package.json')), '26.1.0');
});

test('jest-expo jest-environment-jsdom parses and serializes with its nested jsdom parse5 edge', () => {
  const jestEnvironment = resolveMobileJestEnvironment();
  exerciseJsdom(createRequire(jestEnvironment.entry), '20.0.3');
});

test('@types/jsdom declaration resolves and exercises its parse5 8 edge', async () => {
  const jestEnvironment = resolveMobileJestEnvironment();
  const jestEnvironmentRequire = createRequire(jestEnvironment.entry);
  const typesJsdomPackagePath = jestEnvironmentRequire.resolve('@types/jsdom/package.json');
  const typesJsdomPackageJson = JSON.parse(readFileSync(typesJsdomPackagePath, 'utf8'));
  const typesJsdomRequire = createRequire(typesJsdomPackagePath);
  const parse5Artifact = resolveDependency(typesJsdomRequire, 'parse5');
  const parse5 = await import(pathToFileURL(parse5Artifact.entry).href);

  assert.equal(typesJsdomPackageJson.version, '20.0.1');
  const baseDeclaration = readFileSync(join(dirname(typesJsdomPackagePath), 'base.d.ts'), 'utf8');
  assert.match(baseDeclaration, /import \{ Token \} from "parse5";/);
  assert.match(baseDeclaration, /nodeLocation\(node: Node\): Token\.Location/);
  assert.equal(parse5Artifact.packageJson.version, '8.1.1');
  const fragment = parse5.parseFragment('<p>A &amp; B 🚀</p>', {
    sourceCodeLocationInfo: true,
  });
  assert.equal(fragment.childNodes[0].sourceCodeLocation.startLine, 1);
  assert.equal(parse5.serialize(fragment), '<p>A &amp; B 🚀</p>');
});
