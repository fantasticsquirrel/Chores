import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const mobileRequire = createRequire(join(repositoryRoot, 'mobile/package.json'));
const expoPackagePath = mobileRequire.resolve('expo/package.json');
const expoRequire = createRequire(expoPackagePath);
const expoCliPackagePath = expoRequire.resolve('@expo/cli/package.json');
const expoCliRequire = createRequire(expoCliPackagePath);
const frontendRequire = createRequire(join(repositoryRoot, 'frontend/package.json'));
const { JSDOM } = frontendRequire('jsdom');

const distributions = [
  {
    filename: 'forge.min.js',
    sha256: 'e64fd9dd00bb88575756b497d7426019e4eb4a9c20422f7ea122c09466b31ab8',
  },
  {
    filename: 'forge.all.min.js',
    sha256: '33329b09c9b404d07f9afb04a1d3fd3f6119a9a9b1263dd954aac2bc324b5577',
  },
];

test('node-forge packaged browser distributions preserve compatibility and integrity', async (t) => {
  const forgePackagePath = expoCliRequire.resolve('node-forge/package.json');
  const forgePackage = JSON.parse(await readFile(forgePackagePath, 'utf8'));
  assert.equal(forgePackage.version, '1.4.4');

  const message = 'Chore Tracker browser compatibility \u2713';
  const expectedDigest = createHash('sha256').update(message, 'utf8').digest('hex');

  for (const distribution of distributions) {
    await t.test(distribution.filename, async () => {
      const distributionPath = join(dirname(forgePackagePath), 'dist', distribution.filename);
      const bytes = await readFile(distributionPath);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), distribution.sha256);

      const dom = new JSDOM('', { runScripts: 'outside-only' });
      try {
        dom.window.jQuery = () => {};
        dom.window.eval(bytes.toString('utf8'));
        const digest = dom.window.forge.md.sha256.create().update(message, 'utf8').digest().toHex();
        assert.equal(digest, expectedDigest);
      } finally {
        dom.window.close();
      }
    });
  }
});
