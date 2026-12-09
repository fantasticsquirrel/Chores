import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/ci-quality-gates.yml', import.meta.url), 'utf8');

test('runner scratch is configured in step context, not workflow or job env', () => {
  assert.doesNotMatch(workflow.split('\njobs:')[0], /runner\.temp/);
  for (const name of ['web-mobile-quality', 'backend-quality', 'focused-browser-smoke']) {
    const job = workflow.split(`  ${name}:`)[1].split(/\n  [a-z][a-z-]+:/)[0];
    assert.doesNotMatch(job.split('    steps:')[0], /runner\.temp/);
    assert.match(job, /- name: Configure runner scratch\s+env:\s+TMPDIR: \$\{\{ runner\.temp \}\}/);
    assert.match(job, /test -d "\$TMPDIR"/);
    assert.match(job, /printf 'TMPDIR=%s\\n' "\$TMPDIR" >> "\$GITHUB_ENV"/);
    assert.ok(job.indexOf('Configure runner scratch') < job.indexOf('Check out repository'));
  }
});

test('focused smoke supplies a clean-interpreter private scratch and removes it', () => {
  const run = workflow
    .split('      - name: Focused isolated Chromium smoke')[1]
    .split('        run: |\n')[1]
    .replace(/^ {10}/gm, '');
  const [pythonBin, cleanRoot] = execFileSync(
    'python3',
    [
      '-I',
      '-c',
      'import os,sys,tempfile; print(os.path.realpath(sys.executable), tempfile.gettempdir(), sep="\\n")',
    ],
    { encoding: 'utf8', env: { PATH: '/usr/local/bin:/usr/bin:/bin' } },
  ).trim().split('\n');
  const cwd = mkdtempSync(join(tmpdir(), 'synthetic-runner-'));
  const inheritedTmp = join(cwd, 'inherited');
  mkdirSync(inheritedTmp);
  try {
    const stub = `npm() { printf '%s\\n' "$TMPDIR"; stat -c '%a' "$TMPDIR"; return 1; }`;
    let stdout = '';
    assert.throws(
      () => execFileSync('/bin/bash', ['-euo', 'pipefail', '-c', `${stub}\n${run}`], {
        cwd,
        encoding: 'utf8',
        env: { FAMILY_MANAGER_PYTHON_BIN: pythonBin, PATH: '/usr/bin:/bin', TMPDIR: inheritedTmp },
      }),
      (error) => ((stdout = error.stdout), error.status === 1),
    );
    const [suppliedScratch, mode] = stdout.trim().split('\n');
    assert.equal(dirname(suppliedScratch), cleanRoot);
    assert.notEqual(suppliedScratch, inheritedTmp);
    assert.equal(mode, '700');
    assert.equal(existsSync(suppliedScratch), false);
    assert.equal(existsSync(inheritedTmp), true);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
