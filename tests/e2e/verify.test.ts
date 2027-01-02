// End-to-end: the packed tarball, installed like a consumer would, must render,
// verify, and catch a regression through the real Docker path. Needs Docker.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const packageRoot = resolve(import.meta.dirname, '../..');
const workspace = resolve(process.env.E2E_WORKSPACE ?? join(tmpdir(), `portable-vrt-e2e-${process.pid}`));
const project = join(workspace, 'project');
const baseline = join(project, 'vrt/__screenshots__/home/default.png');

const cli = (...args: string[]): Promise<{ code: number; output: string }> => new Promise((done, reject) => {
  const child = spawn(join(project, 'node_modules/.bin/portable-vrt'), args, { cwd: project, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; }); child.stderr.on('data', (chunk) => { output += chunk; });
  child.once('error', reject); child.once('exit', (code) => done({ code: code ?? 1, output }));
});
const git = (...args: string[]) => exec('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...args], { cwd: project });
const sha256 = async (file: string): Promise<string> => createHash('sha256').update(await readFile(file)).digest('hex');
const pngsUnder = async (directory: string): Promise<string[]> => (await readdir(directory, { recursive: true }).catch(() => [] as string[])).filter((file) => file.endsWith('.png'));
const expectRun = async (label: string, args: string[], expectedCode: number): Promise<string> => {
  const result = await cli(...args);
  assert.equal(result.code, expectedCode, `${label}: expected exit ${expectedCode}, got ${result.code}\n${result.output}`);
  return result.output;
};

test('packed tarball: update, verify twice, then catch text and color regressions', async () => {
  await rm(workspace, { recursive: true, force: true });
  await mkdir(project, { recursive: true });
  const root = await realpath(project);
  const packed = JSON.parse((await exec('npm', ['pack', '--json', '--pack-destination', workspace], { cwd: packageRoot })).stdout) as Array<{ filename: string }>;
  const tarball = join(workspace, packed[0]!.filename);
  try {
    await cp(join(packageRoot, 'fixtures/static'), root, { recursive: true });
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'portable-vrt-e2e', private: true }));
    await writeFile(join(root, '.gitignore'), 'node_modules/\nvrt/test-results/\nvrt/playwright-report/\n');
    await exec('npm', ['install', '--no-audit', '--no-fund', tarball], { cwd: root });

    await expectRun('update', ['update'], 0);
    const original = await sha256(baseline);
    if (process.getuid) assert.equal((await stat(baseline)).uid, process.getuid(), 'the baseline is not owned by the user who ran update');
    await git('init', '-q'); await git('add', '-A'); await git('commit', '-q', '-m', 'baseline');

    for (const attempt of [1, 2]) {
      await expectRun(`verify #${attempt}`, ['verify'], 0);
      assert.equal(await sha256(baseline), original, `verify #${attempt} rewrote the baseline`);
      assert.deepEqual(await pngsUnder(join(root, 'vrt/test-results')), [], `verify #${attempt} left result images behind`);
      assert.equal((await git('status', '--porcelain')).stdout, '', `verify #${attempt} left the tree dirty`);
    }

    const page = join(root, 'index.html');
    await writeFile(page, (await readFile(page, 'utf8')).replace('Welcome', 'Welcome back'));
    const output = await expectRun('verify after a visual change', ['verify'], 1);
    assert.match(output, /1 failed/, 'Playwright did not report the changed state as failed');
    assert.ok((await pngsUnder(join(root, 'vrt/test-results'))).some((file) => file.endsWith('-diff.png')), 'no diff image was written for the failure');
    assert.equal(await sha256(baseline), original, 'a failing verify rewrote the baseline');

    await git('checkout', '--', 'index.html');
    await expectRun('verify after reverting', ['verify'], 0);

    const addSquare = async (size: number): Promise<void> =>
      writeFile(page, (await readFile(page, 'utf8')).replace('</body>', `<div style="position: fixed; top: 0; left: 0; width: ${size}px; height: ${size}px; background: black"></div></body>`));

    const configFile = join(root, 'portable-vrt.config.ts');
    const setComparison = async (comparison: string): Promise<void> =>
      writeFile(configFile, (await readFile(configFile, 'utf8')).replace('defineConfig({', `defineConfig({ comparison: ${comparison},`));

    await addSquare(3);
    await expectRun('verify after 9 changed pixels', ['verify'], 0);
    await setComparison('{ maxDiffPixels: 0 }');
    await expectRun('verify after 9 changed pixels with maxDiffPixels 0', ['verify'], 1);
    await git('checkout', '--', 'portable-vrt.config.ts');
    await git('checkout', '--', 'index.html');
    await addSquare(4);
    await expectRun('verify after 16 changed pixels', ['verify'], 1);
    await git('checkout', '--', 'index.html');

    const bodyWithBackground = async (color: string): Promise<void> =>
      writeFile(page, (await readFile(page, 'utf8')).replace(/<body[^>]*>/, `<body style="background: ${color}">`));

    await bodyWithBackground('#fefefe');
    await expectRun('verify after an invisible color change', ['verify'], 0);
    await expectRun('update after an invisible color change', ['update'], 0);
    assert.equal(await sha256(baseline), original, 'update rewrote a baseline that verify accepts');

    await bodyWithBackground('#f5f5f5');
    await expectRun('verify after a light color change', ['verify'], 1);
    await setComparison('{ threshold: 0.05 }');
    await expectRun('verify after a light color change with threshold 0.05', ['verify'], 0);
    await expectRun('update after a light color change with threshold 0.05', ['update'], 0);
    assert.equal(await sha256(baseline), original, 'update ignored the configured threshold');
    await git('checkout', '--', 'portable-vrt.config.ts');
    await expectRun('update after a light color change', ['update'], 0);
    assert.notEqual(await sha256(baseline), original, 'update kept a baseline whose colors are out of date');
    await expectRun('verify after updating', ['verify'], 0);
    await rm(workspace, { recursive: true, force: true });
  } catch (error) {
    console.error(`e2e workspace kept for inspection: ${workspace}`);
    throw error;
  }
});
