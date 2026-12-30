import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { installCleanup, startApp, stopProcess } from './processes.js';
import type { ResolvedConfig } from './types.js';

const require = createRequire(import.meta.url);
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const playwrightRoot = resolve(dirname(require.resolve('@playwright/test/package.json')));
const playwrightVersion = (require('@playwright/test/package.json') as { version: string }).version;

const findPackage = (name: string, fromDir: string): { linkDir: string; packageDir: string } | undefined => {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    const linkDir = join(dir, 'node_modules');
    if (existsSync(join(linkDir, name, 'package.json'))) return { linkDir, packageDir: realpathSync(join(linkDir, name)) };
    if (dirname(dir) === dir) return undefined;
  }
};

// Paths the container needs to load a package and its runtime dependencies: each
// package's real folder plus the node_modules folder holding the link Node follows
// to reach it. pnpm keeps every package in its own store folder and links its
// dependencies next to it, so mounting the package folders alone breaks resolution.
// Peers are mounted when the consumer installed them (the optional `typescript`).
export const dependencyMounts = (packageDir: string): string[] => {
  const mounts = new Set<string>();
  const visited = new Set<string>();
  const visit = (dir: string): void => {
    if (visited.has(dir)) return;
    visited.add(dir);
    mounts.add(dir);
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string>; peerDependencies?: Record<string, string> };
    for (const name of Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies })) {
      const found = findPackage(name, dir);
      if (!found) continue;
      mounts.add(found.linkDir);
      visit(found.packageDir);
    }
  };
  visit(realpathSync(packageDir));
  return [...mounts];
};

// On Linux the container's root user would own every baseline it writes into the
// bind-mounted project; Docker Desktop on macOS maps ownership back to the host user.
export const containerUserArgs = (platform: NodeJS.Platform, uid: number | undefined, gid: number | undefined): string[] =>
  platform === 'linux' && uid !== undefined && gid !== undefined ? ['--user', `${uid}:${gid}`, '--env', 'HOME=/tmp'] : [];

const run = (command: string, args: string[], options: { cwd?: string; stdio?: 'inherit' | 'pipe' } = {}): Promise<{ code: number; output: string }> => new Promise((done, reject) => {
  const child = spawn(command, args, { cwd: options.cwd, stdio: options.stdio === 'inherit' ? 'inherit' : ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout?.on('data', (chunk) => { output += chunk; }); child.stderr?.on('data', (chunk) => { output += chunk; });
  child.once('error', reject); child.once('exit', (code) => done({ code: code ?? 1, output }));
});

export const dockerAvailable = async (): Promise<boolean> => (await run('docker', ['info'])).code === 0;
export const imageName = (): string => `mcr.microsoft.com/playwright:v${playwrightVersion}-noble`;

// Playwright's per-pixel color tolerance (0 to 1). Its default of 0.2 lets white pass as
// `#d9d9d9`; 0 fails on one-step rounding differences between two runs of the same page.
const colorThreshold = 0.02;
// Chromium can draw the edge of the same icon in two slightly different ways, which changes a
// few pixels by more than the color tolerance.
const allowedDiffPixels = 10;

const runtimeFiles = async (config: ResolvedConfig, grep: string | undefined): Promise<{ directory: string; spec: string; pwConfig: string }> => {
  const directory = resolve(config.rootDir, config.output.results, '..', '.portable-vrt-runtime');
  await mkdir(directory, { recursive: true });
  const configModule = pathToFileURL(resolve(packageRoot, 'dist/config.js')).href;
  const renderModule = pathToFileURL(resolve(packageRoot, 'dist/render.js')).href;
  const configUrl = pathToFileURL(config.configPath).href;
  const spec = resolve(directory, 'portable-vrt.spec.mjs');
  const pwConfig = resolve(directory, 'playwright.config.mjs');
  await writeFile(spec, `import { test, expect } from ${JSON.stringify(pathToFileURL(resolve(playwrightRoot, 'index.mjs')).href)};\nimport { loadConfig } from ${JSON.stringify(configModule)};\nimport { preparePage, baselineParts } from ${JSON.stringify(renderModule)};\nconst config = await loadConfig(${JSON.stringify(config.configPath)});\nconst first = Object.keys(config.viewports)[0];\nfor (const state of config.states) {\n  test(state.id, async ({ page }, info) => {\n    await preparePage(page, state, config);\n    await expect(page).toHaveScreenshot(baselineParts(state, info.project.name, first), { mask: (state.masks ?? []).map((item) => page.locator(item.selector)) });\n  });\n}\n`);
  await writeFile(pwConfig, `export default { testDir: ${JSON.stringify(directory)}, testMatch: ${JSON.stringify(spec)}, fullyParallel: false, workers: 1, retries: 0, reporter: [['list'], ['html', { outputFolder: ${JSON.stringify(resolve(config.rootDir, config.output.report))}, open: 'never' }]], timeout: 60000, grep: ${grep ? `new RegExp(${JSON.stringify(grep)})` : 'undefined'}, expect: { timeout: 10000, toHaveScreenshot: { maxDiffPixels: ${allowedDiffPixels}, threshold: ${colorThreshold}, animations: 'disabled', caret: 'hide' } }, snapshotPathTemplate: ${JSON.stringify(resolve(config.rootDir, config.output.baselines))} + '/{arg}{ext}', outputDir: ${JSON.stringify(resolve(config.rootDir, config.output.results))}, use: { baseURL: 'http://host.docker.internal:${config.server.port}', browserName: 'chromium', deviceScaleFactor: 1, locale: ${JSON.stringify(config.determinism.locale)}, timezoneId: ${JSON.stringify(config.determinism.timezone)}, trace: 'retain-on-failure' }, projects: ${JSON.stringify(Object.entries(config.viewports).map(([name, viewport]) => ({ name, use: { viewport } })))} };\n`);
  return { directory, spec, pwConfig };
};

export const runDocker = async (config: ResolvedConfig, update: boolean, grep?: string): Promise<void> => {
  if (update && grep) throw new Error('filtered updates are forbidden; run a complete portable-vrt update');
  if (!(await dockerAvailable())) throw new Error('Docker is unavailable; start Docker Desktop (macOS) or the Docker daemon (Linux), then retry');
  const app = await startApp(config);
  const runtime = await runtimeFiles(config, grep);
  const mounts = new Set([config.rootDir, ...dependencyMounts(packageRoot)]);
  const name = `portable-vrt-${process.pid}-${Date.now()}`;
  const args = ['run', '--rm', '--name', name, '--platform', 'linux/amd64', '--add-host', 'host.docker.internal:host-gateway', '--ipc=host', ...containerUserArgs(process.platform, process.getuid?.(), process.getgid?.())];
  mounts.forEach((mount) => args.push('--volume', `${mount}:${mount}`));
  args.push('--workdir', config.rootDir, imageName(), 'node', resolve(playwrightRoot, 'cli.js'), 'test', runtime.spec, '--config', runtime.pwConfig);
  if (update) args.push('--update-snapshots');
  const removeHandlers = installCleanup(() => { void run('docker', ['stop', name]); stopProcess(app); });
  try {
    const result = await run('docker', args, { stdio: 'inherit' });
    if (result.code) throw new Error(`Playwright exited with status ${result.code}`);
  } finally {
    removeHandlers(); stopProcess(app); await rm(runtime.directory, { recursive: true, force: true });
  }
};
