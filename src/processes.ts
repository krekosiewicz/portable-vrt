import { spawn, type ChildProcess } from 'node:child_process';
import { createConnection } from 'node:net';
import type { ResolvedConfig } from './types.js';

const answers = (port: number, host: string): Promise<boolean> => new Promise((resolve) => {
  const socket = createConnection({ port, host }).once('connect', () => { socket.destroy(); resolve(true); }).once('error', () => resolve(false));
});

// Connect instead of bind: binding 127.0.0.1 succeeds beside an IPv6-wildcard
// listener on macOS, so a stray server on the same port would go unseen.
export const isPortFree = async (port: number): Promise<boolean> => !(await answers(port, '127.0.0.1')) && !(await answers(port, '::1'));

export const waitForPort = async (port: number, timeout: number, host = '127.0.0.1'): Promise<void> => {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await answers(port, host)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`server did not become ready on ${host}:${port} within ${timeout}ms`);
};

export const startApp = async (config: ResolvedConfig): Promise<ChildProcess> => {
  if (!(await isPortFree(config.server.port))) throw new Error(`port ${config.server.port} is already occupied; stop that process or change server.port`);
  const child = spawn(config.server.command, { cwd: config.rootDir, env: { ...process.env, ...config.server.env }, shell: true, stdio: 'inherit', detached: process.platform !== 'win32' });
  try { await waitForPort(config.server.port, config.server.startupTimeout); return child; }
  catch (error) { stopProcess(child); throw error; }
};

export const stopProcess = (child: ChildProcess | undefined): void => {
  if (!child?.pid || child.killed) return;
  try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
};

export const installCleanup = (cleanup: () => void): (() => void) => {
  const handlers = new Map<NodeJS.Signals, () => void>();
  (['SIGINT', 'SIGTERM'] as NodeJS.Signals[]).forEach((signal) => {
    const handler = () => { cleanup(); process.exitCode = 130; };
    handlers.set(signal, handler); process.once(signal, handler);
  });
  return () => handlers.forEach((handler, signal) => process.off(signal, handler));
};
