import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PortableVrtConfig, ResolvedConfig } from './types.js';

export const defineConfig = (config: PortableVrtConfig): PortableVrtConfig => config;

// Playwright's own default of 0.2 lets white pass as `#d9d9d9`; 0 fails on one-step rounding
// differences between two runs of the same page.
const defaultThreshold = 0.02;
// Chromium can draw the edge of the same icon in two slightly different ways, which changes a
// few pixels by more than the color tolerance.
const defaultMaxDiffPixels = 10;

const safeRelative = (value: string, field: string): string => {
  if (isAbsolute(value) || relative('.', value).startsWith('..')) throw new Error(`${field} must stay inside the project: ${value}`);
  return value;
};

export const validateConfig = (config: PortableVrtConfig, configPath: string): ResolvedConfig => {
  if (!config.server?.command) throw new Error('server.command is required');
  if (!Number.isInteger(config.server.port) || config.server.port < 1 || config.server.port > 65535) throw new Error('server.port must be an integer from 1 to 65535');
  if (!Object.keys(config.viewports ?? {}).length) throw new Error('at least one viewport is required');
  Object.entries(config.viewports).forEach(([name, viewport]) => {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error(`invalid viewport name: ${name}`);
    if (!Number.isInteger(viewport.width) || !Number.isInteger(viewport.height) || viewport.width < 1 || viewport.height < 1) throw new Error(`viewport ${name} needs positive integer width and height`);
  });
  const ids = new Set<string>();
  config.states.forEach((state) => {
    if (!/^[a-z0-9][a-z0-9/_-]*$/.test(state.id) || state.id.includes('//') || state.id.split('/').includes('..')) throw new Error(`unsafe state id: ${state.id}`);
    if (ids.has(state.id)) throw new Error(`duplicate state id: ${state.id}`);
    ids.add(state.id);
    if (!state.path.startsWith('/')) throw new Error(`state ${state.id} path must start with /`);
    if (!state.ready.length) throw new Error(`state ${state.id} needs at least one ready locator`);
    state.masks?.forEach((mask) => { if (!mask.reason.trim()) throw new Error(`mask ${mask.selector} in ${state.id} needs a reason`); });
  });
  const rootDir = dirname(configPath);
  const output = {
    baselines: safeRelative(config.output?.baselines ?? 'vrt/__screenshots__', 'output.baselines'),
    previews: safeRelative(config.output?.previews ?? 'vrt/.shots', 'output.previews'),
    results: safeRelative(config.output?.results ?? 'vrt/test-results', 'output.results'),
    report: safeRelative(config.output?.report ?? 'vrt/playwright-report', 'output.report'),
  };
  if (resolve(rootDir, output.baselines) === resolve(rootDir, output.previews)) throw new Error('preview and baseline paths must differ');
  const time = config.determinism?.time ?? '2026-01-01T12:00:00Z';
  if (Number.isNaN(Date.parse(time))) throw new Error(`determinism.time is invalid: ${time}`);
  const comparison = {
    threshold: config.comparison?.threshold ?? defaultThreshold,
    maxDiffPixels: config.comparison?.maxDiffPixels ?? defaultMaxDiffPixels,
  };
  if (!Number.isFinite(comparison.threshold) || comparison.threshold < 0 || comparison.threshold > 1) throw new Error(`comparison.threshold must be a number from 0 to 1: ${comparison.threshold}`);
  if (!Number.isInteger(comparison.maxDiffPixels) || comparison.maxDiffPixels < 0) throw new Error(`comparison.maxDiffPixels must be an integer of 0 or more: ${comparison.maxDiffPixels}`);
  return {
    ...config,
    configPath,
    rootDir,
    server: { ...config.server, env: config.server.env ?? {}, startupTimeout: config.server.startupTimeout ?? 30_000 },
    determinism: {
      time,
      timezone: config.determinism?.timezone ?? 'UTC',
      locale: config.determinism?.locale ?? 'en-US',
      reducedMotion: config.determinism?.reducedMotion ?? 'reduce',
      randomSeed: config.determinism?.randomSeed ?? 0xc0ffee,
    },
    comparison,
    output,
  };
};

export const findConfig = (cwd = process.cwd()): string => {
  const found = ['portable-vrt.config.ts', 'portable-vrt.config.mts', 'portable-vrt.config.js', 'portable-vrt.config.mjs']
    .map((name) => resolve(cwd, name)).find(existsSync);
  if (!found) throw new Error(`portable-vrt config not found in ${cwd}`);
  return found;
};

type Transpile = (source: string, path: string) => string;

const isMissingModule = (error: unknown): boolean => (error as { code?: string }).code === 'ERR_MODULE_NOT_FOUND';

// `typescript` is an optional peer: a TypeScript project already has it, so the package
// reuses that copy instead of installing its own. Without it, Node's built-in type
// stripping (22.13+) handles configs that use only erasable syntax. A namespace import,
// because Node before 22.13 has no such export and a named import would fail to link.
export const loadTranspiler = async (importTypeScript = () => import('typescript')): Promise<Transpile> => {
  try {
    const { default: ts } = await importTypeScript();
    return (source, path) => {
      const output = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        fileName: path,
        reportDiagnostics: true,
      });
      const errors = output.diagnostics?.filter((item) => item.category === ts.DiagnosticCategory.Error) ?? [];
      if (errors.length) throw new Error(`could not compile ${path}: ${errors.map((item) => ts.flattenDiagnosticMessageText(item.messageText, '\n')).join('; ')}`);
      return output.outputText;
    };
  } catch (error) {
    if (!isMissingModule(error)) throw error;
  }
  const { stripTypeScriptTypes } = nodeModule;
  if (typeof stripTypeScriptTypes !== 'function') throw new Error('a TypeScript config needs the typescript package or Node.js 22.13+; install typescript or rename the config to portable-vrt.config.mjs');
  return (source, path) => {
    try { return stripTypeScriptTypes(source); }
    catch (error) { throw new Error(`could not compile ${path} without the typescript package (only erasable syntax is supported): ${(error as Error).message}`); }
  };
};

export const loadConfig = async (path = findConfig()): Promise<ResolvedConfig> => {
  let importPath = path;
  let temporary: string | undefined;
  if (/\.m?ts$/.test(path)) {
    const transpile = await loadTranspiler();
    temporary = `${path}.${process.pid}.${Date.now()}.mjs`;
    writeFileSync(temporary, transpile(readFileSync(path, 'utf8'), path));
    importPath = temporary;
  }
  try {
    const loaded = await import(`${pathToFileURL(importPath).href}?t=${Date.now()}`) as { default?: PortableVrtConfig };
    if (!loaded.default) throw new Error(`${path} must have a default export`);
    return validateConfig(loaded.default, path);
  } finally {
    if (temporary) unlinkSync(temporary);
  }
};
