import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import test from 'node:test';
import { containerUserArgs, dependencyMounts } from '../src/docker.js';

const writePackage = async (dir: string, manifest: object): Promise<void> => {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify(manifest));
};
const mounted = (path: string, mounts: string[]): boolean => mounts.some((mount) => path === mount || path.startsWith(mount + sep));

test('mounts pnpm store folders and the links between them', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'portable-vrt-mounts-')));
  try {
    const store = join(root, 'node_modules', '.pnpm');
    const folder = (name: string): string => join(store, `${name}@1.0.0`, 'node_modules');
    const app = join(folder('app'), 'app');
    const runner = join(folder('runner'), 'runner');
    const core = join(folder('core'), 'core');
    await writePackage(app, { name: 'app', dependencies: { runner: '1.0.0' }, optionalDependencies: { 'not-installed': '1.0.0' } });
    await writePackage(runner, { name: 'runner', dependencies: { core: '1.0.0', app: '1.0.0' } });
    await writePackage(core, { name: 'core' });
    const links = [
      [join(folder('app'), 'runner'), join('..', '..', 'runner@1.0.0', 'node_modules', 'runner')],
      [join(folder('runner'), 'core'), join('..', '..', 'core@1.0.0', 'node_modules', 'core')],
      [join(folder('runner'), 'app'), join('..', '..', 'app@1.0.0', 'node_modules', 'app')],
    ];
    for (const [link, target] of links) await symlink(target!, link!);
    const mounts = dependencyMounts(app);
    for (const path of [app, runner, core, ...links.map(([link]) => link!)]) assert(mounted(path, mounts), `${path} is not mounted`);
    assert(!mounted(store, mounts), 'mounts the whole store');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('mounts every runtime dependency of the package itself', () => {
  const mounts = dependencyMounts(process.cwd());
  for (const name of ['@playwright/test', 'playwright', 'playwright-core', 'typescript']) {
    assert(mounted(join(process.cwd(), 'node_modules', name), mounts), `${name} is not mounted`);
  }
});

test('runs the container as the host user on Linux only', () => {
  assert.deepEqual(containerUserArgs('linux', 1001, 121), ['--user', '1001:121', '--env', 'HOME=/tmp']);
  assert.deepEqual(containerUserArgs('darwin', 501, 20), []);
  assert.deepEqual(containerUserArgs('win32', undefined, undefined), []);
});
