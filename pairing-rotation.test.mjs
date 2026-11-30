import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

const stub = [
  'export const defaultWorkspace = ".";',
  'export const address = id => id;',
  'export const sessionTitle = () => "";',
  'export const workspaceBaseline = async () => ({items: []});',
  'export const call = async () => ({items: []});',
  'export const page = async () => ({items: []});',
  'export class Problem extends Error { constructor(status, message) { super(message); this.status = status; } }',
  'export async function follow(id, emit) { emit("snapshot", {id}); }',
].join('\n');

test('rotation persists the replacement code, invalidates old cookies, and ends existing streams', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-pairing-test-'));
  let listener;
  t.after(async () => {
    await listener?.stop();
    await rm(directory, { recursive: true, force: true });
  });

  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  const origin = 'http://127.0.0.1:' + port;
  const data = join(directory, 'credentials');
  const source = new URL('./', import.meta.url);
  for (const name of ['server.mjs', 'direct.mjs', 'winacl.mjs', 'public']) {
    await cp(new URL(name, source), join(directory, name), { recursive: true });
  }
  await writeFile(join(directory, 'dsh.mjs'), stub);
  process.env.DSH_MOBILE_DATA_DIR = data;
  process.env.DSH_MOBILE_PORT = String(port);
  const { startMobileServer } = await import(pathToFileURL(join(directory, 'server.mjs')));
  listener = await startMobileServer();

  const login = key => fetch(origin + '/api/login', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ key }),
  });
  const sessions = cookie => fetch(origin + '/api/sessions', { headers: { cookie } });
  const cookieFrom = response => response.headers.get('set-cookie').split(';')[0];
  const oldCode = listener.pairingCode;
  const first = await login(oldCode);
  assert.equal(first.status, 200);
  const oldCookie = cookieFrom(first);
  const stream = await fetch(origin + '/api/sessions/test/events', {
    headers: { cookie: oldCookie }, signal: AbortSignal.timeout(12_000),
  });
  assert.equal(stream.status, 200);
  const reader = stream.body.getReader();
  assert.equal((await reader.read()).done, false);

  if (process.platform === 'win32') {
    const original = join(data, 'access-key.txt');
    const displaced = join(data, 'saved-test-code.txt');
    await rename(original, displaced);
    await mkdir(original);
    await assert.rejects(listener.rotatePairing(), { code: 'acl-unhardened' });
    assert.equal(listener.pairingCode.length, 24);
    assert.ok(listener.pairingCode === oldCode);
    await rm(original, { recursive: true });
    await rename(displaced, original);
    assert.equal((await sessions(oldCookie)).status, 200);
  }

  await listener.rotatePairing();
  const replacement = listener.pairingCode;
  assert.ok(oldCode !== replacement);
  assert.equal((await sessions(oldCookie)).status, 401);
  assert.equal((await login(oldCode)).status, 401);
  assert.equal((await login(replacement)).status, 200);
  const ended = await reader.read().then(frame => frame.done, error => error.name === 'TypeError');
  assert.equal(ended, true);
  assert.deepEqual(await readdir(data), ['access-key.txt']);
  await listener.stop();
  listener = await startMobileServer();
  assert.ok(listener.pairingCode === replacement);
  assert.equal((await login(replacement)).status, 200);
});
