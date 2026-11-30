import { execFile } from 'node:child_process';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { historyEvent, streamDelta, streamParts, visibleText } from './timeline-events.mjs';

const execFileAsync = promisify(execFile);

function detectDesktopDirectory() {
  const configured = process.env.DSH_MOBILE_INSTALL_DIR?.trim();
  if (configured) return resolve(configured);
  let current = dirname(process.execPath);
  for (;;) {
    if (existsSync(join(current, 'DeepSeek Harness.exe'))) return current;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  const defaultDirectory = join(process.env.LOCALAPPDATA || homedir(), 'Programs', 'DeepSeek Harness');
  const systemDirectory = process.env.ProgramFiles && join(process.env.ProgramFiles, 'DeepSeek Harness');
  return [defaultDirectory, systemDirectory].find(directory =>
    directory && existsSync(join(directory, 'DeepSeek Harness.exe'))) || defaultDirectory;
}

export const desktopDirectory = detectDesktopDirectory();
export const defaultWorkspace = process.env.DSH_MOBILE_WORKSPACE?.trim() || undefined;
const credentialsPath = join(process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'), '.credentials.yaml');
const unpackedApp = resolve(desktopDirectory, 'resources', 'app', 'package.json');
const desktopRequire = createRequire(existsSync(unpackedApp)
  ? unpackedApp : resolve(desktopDirectory, 'resources', 'app.asar', 'package.json'));

export class Problem extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function browserCookie(host) {
  const contents = await readFile(credentialsPath, 'utf8').catch(() => '');
  const lines = contents.split(/\r?\n/u);
  const start = lines.findIndex(line => /^[ \t]+client-connection\/browser-session:[ \t]*$/u.test(line));
  let secret;
  if (start !== -1) {
    const indent = lines[start].search(/\S/u);
    for (const line of lines.slice(start + 1)) {
      if (!line.trim() || line.trimStart().startsWith('#')) continue;
      if (line.search(/\S/u) <= indent) break;
      const match = /^\s+secret:\s*["']?([A-Za-z0-9_-]+)["']?\s*$/u.exec(line);
      if (match) {
        secret = Buffer.from(match[1], 'base64url');
        break;
      }
    }
  }
  if (secret?.length !== 32) throw new Problem(503, '无法连接 DSH 桌面端的本机登录会话。');
  const now = Date.now();
  const payload = Buffer.from(JSON.stringify({
    version: 1, authority: host, issuedAt: now, expiresAt: now + 120_000,
  })).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  secret.fill(0);
  const name = createHash('sha256').update(host).digest('base64url');
  return 'dsh-auth-' + name + '=v1.' + payload + '.' + signature;
}

async function rpc(base, method, args, timeout = 15_000) {
  const rpcId = randomUUID();
  const cookie = await browserCookie(base.host);
  let response;
  try {
    response = await fetch(new URL('/api/' + method, base), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeout),
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } }),
    });
  } catch {
    throw new Problem(503, 'DSH 桌面端连接已断开或响应超时。', 'dsh/unavailable');
  }
  if (!response.ok) throw new Problem(503, 'DSH 桌面端无法完成连接。', 'dsh/unavailable');
  const data = await response.json().catch(() => null);
  if (data?.type !== 'server-response' || data.rpcId !== rpcId) {
    throw new Problem(502, '当前 DSH 版本的接口响应不兼容。');
  }
  if (!data.result?.ok) {
    const code = data.result?.error?.code;
    if (code === 'session/not-found') throw new Problem(404, 'DSH 找不到这个会话。', code);
    if (code === 'workspace/not-found') throw new Problem(404, '工作区已在电脑端移除，请刷新后重试。', code);
    throw new Problem(409, 'DSH 未能完成此操作。', typeof code === 'string' ? code : undefined);
  }
  return data.result.value;
}

const desktopPathInPowerShell = resolve(desktopDirectory, 'DeepSeek Harness.exe').replaceAll("'", "''");
const discoveryScript = [
  "$ProgressPreference = 'SilentlyContinue'",
  "$desktop = @(Get-CimInstance Win32_Process -Filter \"Name='DeepSeek Harness.exe'\" |",
  "  Where-Object { $_.ExecutablePath -eq '" + desktopPathInPowerShell + "' } | Select-Object -ExpandProperty ProcessId)",
  "if ($desktop.Count) {",
  "  netstat.exe -ano -p tcp | ForEach-Object {",
  "    if ($_ -match '^\\s*TCP\\s+127\\.0\\.0\\.1:(\\d+)\\s+0\\.0\\.0\\.0:0\\s+\\S+\\s+(\\d+)\\s*$' -and [int]$Matches[2] -in $desktop) { $Matches[1] }",
  "  }",
  "}",
].join('\n');

async function discover() {
  let stdout;
  try {
    ({ stdout } = await execFileAsync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(discoveryScript, 'utf16le').toString('base64'),
    ], { windowsHide: true, timeout: 10_000 }));
  } catch {
    throw new Problem(503, '无法查找 DSH 桌面端。请确认 DSH 已启动。');
  }
  for (const port of new Set(stdout.trim().split(/\s+/u).filter(value => /^\d{2,5}$/u.test(value)))) {
    const candidate = new URL('http://127.0.0.1:' + port);
    // DSH asks for browser authentication on this route; the desktop's other loopback listeners do not.
    const status = await fetch(new URL('/api/session/list', candidate), {
      redirect: 'manual', signal: AbortSignal.timeout(1_500),
    }).then(response => {
      response.body?.cancel().catch(() => {});
      return response.status;
    }).catch(() => 0);
    if (status !== 401) continue;
    const list = await rpc(candidate, 'session/list', { _request: {} }, 5_000).catch(error => {
      if (error.code !== 'dsh/unavailable') throw error;
    });
    if (Array.isArray(list?.items)) return candidate;
  }
  throw new Problem(503, '请先打开电脑上的 DeepSeek Harness。');
}

let currentHost;
let pendingDiscovery;
async function host() {
  if (currentHost && Date.now() < currentHost.until) return currentHost.url;
  pendingDiscovery ??= discover().then(url => {
    currentHost = { url, until: Date.now() + 20_000 };
    return url;
  }).finally(() => { pendingDiscovery = undefined; });
  return pendingDiscovery;
}

export async function call(method, args, timeout) {
  const base = await host();
  try {
    return await rpc(base, method, args, timeout);
  } catch (error) {
    if (error.code === 'dsh/unavailable' && currentHost?.url === base) currentHost = undefined;
    throw error;
  }
}

export const address = sessionId => ({ kind: 'session', sessionId });
export const pageSize = 35;

export function sessionTitle(values) {
  const value = values?.title;
  return typeof value === 'string' ? value : value?.displayTitle ?? value?.title ?? '';
}

function history(frame) {
  return frame.records.map(record => historyEvent(record.event)).filter(Boolean);
}

export async function page(sessionId, beforeSeq, throughSeq) {
  const result = await call('session/page', { request: {
    address: address(sessionId), beforeSeq, throughSeq, maxMessages: pageSize,
  } });
  return { items: history(result), hasMore: result.hasMore, beforeSeq: result.records[0]?.event.seq };
}

async function openMux(endpoint, args, signal) {
  const base = await host();
  const cookie = await browserCookie(base.host);
  if (signal.aborted) return;
  const WebSocket = desktopRequire('ws');
  const url = new URL('/api/remote.mux', base);
  url.protocol = 'ws:';
  const socket = new WebSocket(url, {
    headers: { cookie, origin: base.origin }, followRedirects: false,
    handshakeTimeout: 6_000, maxPayload: 64 * 1024 * 1024,
  });
  const streamId = randomUUID();
  socket.once('open', () => {
    socket.send(JSON.stringify({ type: 'open', streamId, endpoint, payload: { args } }));
  });
  return { base, socket, streamId };
}

let pendingWorkspaces;
export function workspaceBaseline() {
  pendingWorkspaces ??= readWorkspaceBaseline().finally(() => { pendingWorkspaces = undefined; });
  return pendingWorkspaces;
}

async function readWorkspaceBaseline() {
  const signal = AbortSignal.timeout(10_000);
  const stream = await openMux('workspace/follow', {}, signal);
  const unavailable = () => new Problem(503, '无法读取 DSH 工作区，请刷新重试。');
  if (!stream || signal.aborted) {
    stream?.socket.terminate();
    throw unavailable();
  }
  const { socket, streamId } = stream;
  return new Promise((resolve, reject) => {
    let settled = false;
    function finish(value) {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', fail);
      if (value) resolve(value);
      else reject(unavailable());
      socket.terminate();
    }
    const fail = () => finish();
    signal.addEventListener('abort', fail, { once: true });
    socket.on('error', () => {});
    socket.once('close', fail);
    socket.on('message', raw => {
      try {
        const packet = JSON.parse(raw.toString('utf8'));
        if (packet.streamId !== streamId) return;
        if (packet.type !== 'item' || packet.value?.type !== 'baseline' || !Array.isArray(packet.value.value?.items)) {
          fail();
          return;
        }
        finish(packet.value.value);
      } catch {
        fail();
      }
    });
  });
}

export async function follow(sessionId, send, end, signal) {
  const stream = await openMux('session/follow', {
    request: { address: address(sessionId), maxMessages: pageSize, assistantStream: true },
  }, signal);
  if (!stream || signal.aborted) {
    stream?.socket.terminate();
    return;
  }
  const { base, socket, streamId } = stream;
  let cursor;
  let attemptId;
  let revision;
  let receivedPong = true;
  let pulse;

  const close = () => socket.terminate();
  const opening = setTimeout(close, 12_000);
  signal.addEventListener('abort', close, { once: true });

  socket.on('open', () => {
    pulse = setInterval(() => {
      if (!receivedPong) return close();
      receivedPong = false;
      socket.ping();
    }, 15_000);
  });
  socket.on('pong', () => { receivedPong = true; });
  socket.on('message', raw => {
    try {
      const packet = JSON.parse(raw.toString('utf8'));
      if (packet.streamId !== streamId) return;
      if (packet.type === 'error') {
        send('rejected', { code: packet.error?.code });
        return close();
      }
      if (packet.type === 'end') return close();
      if (packet.type !== 'item') return;
      const frame = packet.value;
      if (frame.type === 'snapshot') {
        if (frame.header?.id !== sessionId || cursor !== undefined) return close();
        clearTimeout(opening);
        cursor = frame.cursor;
        revision = frame.assistantStream?.revision;
        const active = frame.assistantStream?.activeAttempt;
        const attempt = active ? {
          id: active.attemptId, turn: active.turn, step: active.step,
          startedAfterSeq: active.startedAfterSeq, parts: streamParts(active.stream),
        } : null;
        attemptId = attempt?.id;
        send('snapshot', {
          id: sessionId, cwd: frame.header.cwd, cursor, title: sessionTitle(frame.projections?.values),
          items: history(frame), hasMore: frame.hasMore, beforeSeq: frame.records[0]?.event.seq,
          attempt, live: visibleText(attempt?.parts ?? []), hasAttempt: Boolean(attempt),
        });
      } else if (frame.type === 'event') {
        if (frame.event.seq !== cursor + 1) return close();
        cursor = frame.event.seq;
        const item = historyEvent(frame.event);
        if (item) send('history', item);
      } else if (frame.type === 'assistant-stream') {
        const next = frame.frame;
        if (revision !== undefined && next.revision !== revision + 1) return close();
        revision = next.revision;
        if (next.type === 'start') {
          attemptId = next.attemptId;
          send('live', { kind: 'start', id: attemptId, turn: next.turn, step: next.step, startedAfterSeq: next.startedAfterSeq });
        } else if (next.attemptId === attemptId && next.type === 'chunk') {
          const delta = streamDelta(next.chunk);
          if (delta) send(delta.kind === 'text' ? 'live' : 'activity', { ...delta, id: attemptId });
        } else if (next.attemptId === attemptId && next.type === 'end') {
          send('live', { kind: 'end', id: attemptId, outcome: next.outcome });
          attemptId = undefined;
        }
      }
    } catch {
      close();
    }
  });
  socket.on('error', () => {});
  socket.once('close', () => {
    clearTimeout(opening);
    clearInterval(pulse);
    signal.removeEventListener('abort', close);
    if (!signal.aborted) {
      if (cursor === undefined && currentHost?.url === base) currentHost = undefined;
      end();
    }
  });
}
