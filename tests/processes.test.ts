import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:net';
import test from 'node:test';
import { isPortFree, waitForPort } from '../src/processes.js';

const listen = async (host: string): Promise<{ server: Server; port: number }> => {
  const server = createServer(); await new Promise<void>((resolve) => server.listen(0, host, resolve));
  const address = server.address(); assert(address && typeof address === 'object');
  return { server, port: address.port };
};
const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()));
const occupiedBy = async (host: string): Promise<boolean> => {
  const { server, port } = await listen(host);
  try { return await isPortFree(port); } finally { await close(server); }
};

test('detects occupied ports and free ports', async () => {
  const { server, port } = await listen('127.0.0.1');
  try { assert.equal(await isPortFree(port), false); } finally { await close(server); }
  assert.equal(await isPortFree(port), true);
});

test('detects listeners on the IPv6 wildcard (macOS stray server)', async () => {
  assert.equal(await occupiedBy('::'), false);
});

test('detects IPv6-only listeners', async () => {
  assert.equal(await occupiedBy('::1'), false);
});

test('server timeout is actionable', async () => {
  await assert.rejects(waitForPort(9, 30), /did not become ready/);
});
