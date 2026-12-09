import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFileSync(path.join(root, relativePath), "utf8");
const workflow = read(".github/workflows/ci-quality-gates.yml");

function job(name, nextName) {
  const start = workflow.indexOf(`  ${name}:`);
  assert.notEqual(start, -1, `${name} job must exist`);
  const end = nextName === undefined ? workflow.length : workflow.indexOf(`  ${nextName}:`, start);
  assert.notEqual(end, -1, `${nextName} job must follow ${name}`);
  return workflow.slice(start, end);
}

function occurrences(text, pattern) {
  return [...text.matchAll(pattern)].length;
}

test("CI actions are immutable, annotated, least-privilege checkouts", () => {
  const checkout = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1";
  const setupNode = "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0";
  const setupPython = "actions/setup-python@6d4fd22b20465ccc0f7354476588e8df7c9ca0e0 # v7.1.0";

  assert.match(workflow, /^permissions:\n  contents: read$/m);
  assert.match(workflow, /^on:\n  push:\n    branches:\n      - master\n  pull_request:$/m);
  assert.equal(occurrences(workflow, new RegExp(checkout.replaceAll(".", "\\."), "g")), 3);
  assert.equal(occurrences(workflow, new RegExp(setupNode.replaceAll(".", "\\."), "g")), 2);
  assert.equal(occurrences(workflow, new RegExp(setupPython.replaceAll(".", "\\."), "g")), 3);
  assert.doesNotMatch(workflow, /uses: actions\/(?:checkout|setup-node|setup-python)@v\d/);
  assert.equal(occurrences(workflow, /^\s+persist-credentials: false$/gm), 3);
  assert.equal(occurrences(workflow, /^\s+node-version-file: \.nvmrc$/gm), 2);
  assert.equal(occurrences(workflow, /^\s+runs-on: ubuntu-latest$/gm), 3);
});

test("CI consumers install and check the shipped hash lock without editable runtime installs", () => {
  const runtimeLock = path.join(root, "backend", "requirements-runtime.txt");
  const buildLock = path.join(root, "backend", "requirements-build.txt");
  assert.ok(existsSync(runtimeLock), "backend/requirements-runtime.txt must be shipped");
  assert.ok(existsSync(buildLock), "backend/requirements-build.txt must be shipped");
  for (const lockPath of [buildLock, runtimeLock]) {
    const lock = readFileSync(lockPath, "utf8");
    assert.match(lock, /--hash=sha256:/);
    assert.doesNotMatch(lock, /^\s*(?:-e|--editable)\s/m);
  }
  const installer = read("scripts/install-release-runtime.sh");
  assert.equal(occurrences(installer, /--require-hashes/g), 2);
  assert.match(installer, /requirements-build\.txt/);
  assert.match(installer, /requirements-runtime\.txt/);
  assert.match(installer, /--no-build-isolation/);
  assert.match(installer, /python -m pip check/);

  const web = job("web-mobile-quality", "backend-quality");
  const backend = job("backend-quality", "focused-browser-smoke");
  const smoke = job("focused-browser-smoke");
  for (const [name, source] of [["web", web], ["backend", backend], ["smoke", smoke]]) {
    const install = source.indexOf("scripts/install-release-runtime.sh");
    const check = source.indexOf("python -m pip check");
    assert.ok(install >= 0, `${name} must use the release runtime installer`);
    assert.ok(check > install, `${name} must pip-check the installed runtime`);
    assert.match(source, /python -m venv "\$TMPDIR\/backend-runtime"/);
    assert.match(source, /"\$TMPDIR\/backend-runtime\/bin" >> "\$GITHUB_PATH"/);
  }
  assert.doesNotMatch(web, /pip install -e/);
  assert.doesNotMatch(smoke, /pip install -e/);
  assert.doesNotMatch(web, /\bpytest\b/);
  assert.doesNotMatch(smoke, /\bpytest\b/);
  assert.match(backend, /python -m pip freeze --exclude-editable > "\$runtime_constraints"/);
  assert.match(backend, /python -m pip install --constraint "\$runtime_constraints" -e "backend\[dev\]"/);
  assert.ok(backend.indexOf("scripts/install-release-runtime.sh") < backend.indexOf("-e \"backend[dev]\""));
  assert.match(backend, /python -m venv "\$TMPDIR\/pip-audit-tooling"/);
  assert.match(backend, /pip-audit==2\.10\.1/);
  assert.match(backend, /pip-audit" --strict --disable-pip --require-hashes --requirement backend\/requirements-build\.txt --requirement backend\/requirements-runtime\.txt/);
  assert.doesNotMatch(backend, /pip-audit --strict backend/);
});

test("operator and first-parent flows install the release lock before backend execution", () => {
  const readme = read("README.md");
  const operator = readme.slice(readme.indexOf("## Operator Runbook"), readme.indexOf("## Auth Setup"));
  const bootstrap = readme.slice(readme.indexOf("## First Parent Bootstrap Flow"), readme.indexOf("## Production Test Checklist"));
  const install = "scripts/install-release-runtime.sh";

  for (const needle of ["python3.11 -m venv .venv", "source .venv/bin/activate", install, "alembic upgrade head", "-m uvicorn"]) {
    assert.ok(operator.includes(needle), `operator runbook must include ${needle}`);
  }
  for (const needle of ["python3.11 -m venv .venv", "source .venv/bin/activate", install, "PYTHONPATH=backend .venv/bin/python"]) {
    assert.ok(bootstrap.includes(needle), `bootstrap flow must include ${needle}`);
  }
  assert.ok(operator.indexOf(install) < operator.indexOf("alembic upgrade head"));
  assert.ok(operator.indexOf(install) < operator.indexOf("-m uvicorn"));
  assert.doesNotMatch(operator, /backend\[dev\]|pip install -e/);
  assert.ok(bootstrap.indexOf(install) < bootstrap.indexOf("PYTHONPATH=backend .venv/bin/python"));
  assert.doesNotMatch(bootstrap, /backend\[dev\]|pip install -e/);
  assert.match(readme, /### Backend[\s\S]*pip install -e "backend\[dev\]"[\s\S]*## Operator Runbook/);
});

test("focused Chromium smoke is managed, explicit, fail-closed, and ordered", () => {
  const smoke = job("focused-browser-smoke");
  assert.match(smoke, /npx --no-install playwright install --with-deps chromium/);
  assert.match(smoke, /chromium\.executablePath\(\)/);
  assert.match(smoke, /test -x "\$chromium_path"/);
  assert.match(smoke, /PLAYWRIGHT_CHROMIUM_EXECUTABLE=%s/);
  assert.match(smoke, /FAMILY_MANAGER_PYTHON_BIN: \$\{\{ runner\.temp \}\}\/backend-runtime\/bin\/python/);
  const command = smoke.slice(smoke.indexOf("npm run test:smoke --workspace frontend --"));
  const required = [
    "e2e/smoke.spec.ts",
    "e2e/recipes.spec.ts",
    "e2e/homeschool.spec.ts",
    "e2e/settings-workspaces.spec.ts",
    "e2e/family-day.spec.ts",
  ];
  let previous = -1;
  for (const spec of required) {
    const index = command.indexOf(spec);
    assert.ok(index > previous, `${spec} must be explicitly invoked in audit order`);
    assert.ok(existsSync(path.join(root, "frontend", spec)), `${spec} must exist`);
    previous = index;
  }
  assert.doesNotMatch(smoke, /eas build|publish|signing|production deploy/i);
});

test("Node is aligned across local, package, CI, and every EAS profile", () => {
  const nodeVersion = read(".nvmrc").trim();
  const manifest = JSON.parse(read("package.json"));
  const eas = JSON.parse(read("mobile/eas.json"));
  assert.equal(nodeVersion, "22.23.5");
  assert.equal(manifest.engines.node, ">=22.23.5 <23");
  for (const profile of ["development", "apk", "production"]) {
    assert.equal(eas.build[profile].node, nodeVersion);
  }
});
