import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { baselineParts } from '../src/render.js';
import { loadConfig, loadTranspiler, validateConfig } from '../src/config.js';
import type { PortableVrtConfig } from '../src/types.js';

const valid = (): PortableVrtConfig => ({
  server: { command: 'npm run dev', port: 4173 },
  viewports: { desktop: { width: 1366, height: 768 }, mobile: { width: 390, height: 844 } },
  states: [{ id: 'home/default', path: '/', ready: ['main'] }],
});

test('applies documented defaults', () => {
  const config = validateConfig(valid(), '/project/portable-vrt.config.ts');
  assert.equal(config.server.startupTimeout, 30_000);
  assert.equal(config.determinism.randomSeed, 0xc0ffee);
  assert.equal(config.output.baselines, 'vrt/__screenshots__');
  assert.deepEqual(config.comparison, { threshold: 0.02, maxDiffPixels: 10 });
});

test('rejects duplicate and unsafe state IDs', () => {
  const config = valid(); config.states.push({ ...config.states[0]! });
  assert.throws(() => validateConfig(config, '/project/config.ts'), /duplicate state id/);
  config.states = [{ id: '../escape', path: '/', ready: ['main'] }];
  assert.throws(() => validateConfig(config, '/project/config.ts'), /unsafe state id/);
});

test('rejects unsafe outputs and unjustified masks', () => {
  const config = valid(); config.output = { baselines: '../outside' };
  assert.throws(() => validateConfig(config, '/project/config.ts'), /must stay inside/);
  const masked = valid(); masked.states[0]!.masks = [{ selector: '.clock', reason: '' }];
  assert.throws(() => validateConfig(masked, '/project/config.ts'), /needs a reason/);
});

test('overrides one comparison limit and keeps the other default', () => {
  const comparisonOf = (comparison: NonNullable<PortableVrtConfig['comparison']>) => validateConfig({ ...valid(), comparison }, '/project/config.ts').comparison;
  assert.deepEqual(comparisonOf({ threshold: 0.05 }), { threshold: 0.05, maxDiffPixels: 10 });
  assert.deepEqual(comparisonOf({ maxDiffPixels: 0 }), { threshold: 0.02, maxDiffPixels: 0 });
  assert.deepEqual(comparisonOf({ threshold: 0 }), { threshold: 0, maxDiffPixels: 10 });
});

test('rejects comparison limits outside their range', () => {
  for (const threshold of [-0.1, 1.1, Number.NaN]) {
    assert.throws(() => validateConfig({ ...valid(), comparison: { threshold } }, '/project/config.ts'), /comparison\.threshold must be/);
  }
  for (const maxDiffPixels of [-1, 1.5, Number.POSITIVE_INFINITY]) {
    assert.throws(() => validateConfig({ ...valid(), comparison: { maxDiffPixels } }, '/project/config.ts'), /comparison\.maxDiffPixels must be/);
  }
});

test('loads TypeScript config without consumer compilation', async () => {
  const directory = join(tmpdir(), `portable-vrt-${process.pid}-${Date.now()}`); await mkdir(directory);
  const path = join(directory, 'portable-vrt.config.ts');
  await writeFile(path, `const port: number = 4173; export default { server: { command: 'x', port }, viewports: { desktop: { width: 1, height: 1 } }, states: [{ id: 'a/b', path: '/', ready: ['main'] }] };`);
  try { assert.equal((await loadConfig(path)).server.port, 4173); }
  finally { await rm(directory, { recursive: true, force: true }); }
});

test('strips types with Node when the typescript package is missing', async () => {
  const missing = Object.assign(new Error('Cannot find package typescript'), { code: 'ERR_MODULE_NOT_FOUND' });
  const transpile = await loadTranspiler(() => Promise.reject(missing));
  assert.equal(transpile('const port: number = 4173; export default port;', 'config.ts').replace(/\s+/g, ' ').trim(), 'const port = 4173; export default port;');
  assert.throws(() => transpile('enum Mode { A } export default Mode;', 'config.ts'), /only erasable syntax/);
});

test('rethrows typescript load errors other than a missing package', async () => {
  await assert.rejects(loadTranspiler(() => Promise.reject(new Error('broken install'))), /broken install/);
});

test('names nested baselines and viewport suffixes', () => {
  const state = valid().states[0]!;
  assert.deepEqual(baselineParts(state, 'desktop', 'desktop'), ['home', 'default.png']);
  assert.deepEqual(baselineParts(state, 'mobile', 'desktop'), ['home', 'default.mobile.png']);
});
