import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { isIPv6 } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { address, call, defaultWorkspace, follow, page, Problem, sessionTitle, workspaceBaseline } from './dsh.mjs';
import { dataDir, directAddress, directPort, directTls, directUrl } from './direct.mjs';
import { requireCredentialStore } from './winacl.mjs';

export const mobilePort = Number(process.env.DSH_MOBILE_PORT || 4176);
export const localUrl = 'http://127.0.0.1:' + mobilePort;
const cookieName = 'dsh_mobile';
const assets = {
  '/tokens.css': ['tokens.css', 'text/css; charset=utf-8'],
  '/components.css': ['components.css', 'text/css; charset=utf-8'],
  '/markdown.js': ['markdown.js', 'text/javascript; charset=utf-8'],
  '/chat-view.js': ['chat-view.js', 'text/javascript; charset=utf-8'],
  '/chat-model.js': ['chat-model.js', 'text/javascript; charset=utf-8'],
  '/vendor/markdown-it.min.js': ['vendor/markdown-it.min.js', 'text/javascript; charset=utf-8'],
  '/vendor/highlight.min.js': ['vendor/highlight.min.js', 'text/javascript; charset=utf-8'],
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
};
const securityHeaders = {
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
};
export function startMobileServer() {
  return startListener({ host: '127.0.0.1', port: mobilePort });
}

export async function startDirectMobileServer(host = directAddress()) {
  if (!host || !isIPv6(host) || host.includes('%')) throw new Problem(409, '没有可用的公网 IPv6。', 'direct-unavailable');
  const tls = await directTls(host).catch(error => {
    if (error.code === 'acl-unhardened') throw error;
    throw new Problem(409, '无法加载 IPv6 HTTPS 证书。', 'direct-certificate');
  });
  return startListener({ host, port: directPort, tls });
}

async function startListener({ host, port, tls }) {
  const directOrigin = tls ? new URL(directUrl(host)).origin : undefined;
  const keyPath = join(dataDir, tls ? 'direct-access-key.txt' : 'access-key.txt');
  const lifetime = (tls ? 7 : 30) * 24 * 60 * 60;
  const staticFiles = Object.fromEntries(await Promise.all(Object.entries(assets).map(async ([path, [name, type]]) => {
    const bytes = await readFile(new URL('./public/' + name, import.meta.url));
    return [path, [type, bytes]];
  })));

  if (!tls) await requireCredentialStore(dataDir);
  try {
    await writeFile(keyPath, randomBytes(18).toString('base64url') + '\n', { flag: 'wx', mode: 0o600 });
    await requireCredentialStore(dataDir);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const accessKey = (await readFile(keyPath, 'utf8')).trim();
  if (!/^[A-Za-z0-9_-]{24}$/u.test(accessKey)) throw new Error('Invalid pairing key file: ' + keyPath);
  let pairing = pairingKeys(accessKey);
  let pairingGeneration = 0;
  let rotation;
  const failedLogins = new Map();
  const activeStreams = new Set();

  function hash(text) {
    return createHash('sha256').update(text).digest();
  }
  function pairingKeys(code) {
    return {
      code, digest: hash(code),
      signatureKey: createHmac('sha256', code).update('mobile-session-v1').digest(),
    };
  }
  function signature(value) {
    return createHmac('sha256', pairing.signatureKey).update(value).digest('base64url');
  }

  async function replacePairing() {
    await requireCredentialStore(dataDir);
    const next = pairingKeys(randomBytes(18).toString('base64url'));
    const staging = keyPath + '.' + randomBytes(12).toString('hex') + '.tmp';
    try {
      await writeFile(staging, next.code + '\n', { flag: 'wx', mode: 0o600 });
      await rename(staging, keyPath);
    } catch (error) {
      await rm(staging, { force: true }).catch(() => {});
      throw error;
    }
    pairing = next;
    pairingGeneration++;
    failedLogins.clear();
    for (const response of activeStreams) response.destroy();
  }

  function ensurePairingGeneration(generation) {
    if (generation !== pairingGeneration) throw new Problem(401, '请重新配对。');
  }

  function originOf(req) {
    const forwarded = req.headers['x-forwarded-host'];
    const proto = req.headers['x-forwarded-proto'];
    if (directOrigin) {
      const authority = req.headers.host;
      if (!req.socket.encrypted || forwarded !== undefined || proto !== undefined
          || typeof authority !== 'string' || !/^\[[0-9a-f:]+\]:\d{1,5}$/iu.test(authority)
          || !URL.canParse('https://' + authority) || new URL('https://' + authority).origin !== directOrigin) {
        throw new Problem(403, 'IPv6 直连地址不匹配。');
      }
      return directOrigin;
    }
    if (forwarded !== undefined || proto !== undefined) {
      const proxyHost = typeof forwarded === 'string' ? forwarded : req.headers.host;
      const login = req.headers['tailscale-user-login'];
      if (proto === 'https' && typeof login === 'string' && login.trim()
          && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net(?::\d{1,5})?$/iu.test(proxyHost ?? '')) {
        const https = 'https://' + proxyHost;
        if (URL.canParse(https)) return new URL(https).origin;
      }
      throw new Problem(403, '请从已登录的 Tailscale 私有网络访问。');
    }
    const authority = req.headers.host;
    if (authority === '127.0.0.1:' + mobilePort || authority === 'localhost:' + mobilePort) return 'http://' + authority;
    throw new Problem(403, '请使用本机地址或 Tailscale Serve 的私有 HTTPS 地址。');
  }

  function send(res, status, value, extra = {}) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...securityHeaders, ...extra });
    res.end(JSON.stringify(value));
  }

  function cookie(value, origin, age = lifetime) {
    return cookieName + '=' + value + '; Path=/; Max-Age=' + age + '; HttpOnly; SameSite=Strict'
      + (origin.startsWith('https:') ? '; Secure' : '');
  }

  function signedIn(req, origin) {
    const value = req.headers.cookie?.split(/;\s*/u).find(part => part.startsWith(cookieName + '='));
    const pair = value?.slice(cookieName.length + 1).split('.');
    if (pair?.length !== 2 || !/^\d{12,14}$/u.test(pair[0]) || !/^[A-Za-z0-9_-]{43}$/u.test(pair[1])) return false;
    return Number(pair[0]) > Date.now()
      && timingSafeEqual(Buffer.from(pair[1]), Buffer.from(signature(pair[0] + '|' + origin)));
  }

  async function jsonBody(req) {
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
      throw new Problem(415, '请发送 JSON 数据。');
    }
    const limit = 192 * 1024;
    if (Number(req.headers['content-length']) > limit) throw new Problem(413, '消息太长。');
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > limit) throw new Problem(413, '消息太长。');
      chunks.push(chunk);
    }
    try {
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SyntaxError();
      return value;
    } catch {
      throw new Problem(400, '请求格式有误。');
    }
  }

  const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,120}$/u.test(value);
  const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(value);

  async function stream(res, id) {
    if (activeStreams.size >= 12) throw new Problem(429, '打开的实时会话过多。');
    activeStreams.add(res);
    const controller = new AbortController();
    const abort = () => controller.abort();
    res.once('close', abort);
    const heartbeat = setInterval(() => emit('ping', {}), 12_000);
    res.once('close', () => {
      activeStreams.delete(res);
      clearInterval(heartbeat);
    });
    function emit(event, value) {
      if (controller.signal.aborted || res.writableEnded) return;
      if (res.writableLength > 1024 * 1024) return res.destroy();
      res.write('event: ' + event + '\ndata: ' + JSON.stringify(value) + '\n\n');
    }
    res.writeHead(200, {
      ...securityHeaders, 'content-type': 'text/event-stream; charset=utf-8',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    try {
      await follow(id, emit, () => res.end(), controller.signal);
    } catch (error) {
      emit('unavailable', { message: error instanceof Problem ? error.message : '实时连接建立失败。' });
      res.end();
    }
  }

  async function route(req, res) {
    const origin = originOf(req);
    const method = req.method;
    const url = new URL(req.url, origin);
    if (url.origin !== origin) throw new Problem(400, '地址格式有误。');
    const path = url.pathname;
    if (method === 'GET' && Object.hasOwn(staticFiles, path)) {
      const [type, bytes] = staticFiles[path];
      res.writeHead(200, { ...securityHeaders, 'content-type': type, 'content-length': bytes.length });
      return res.end(bytes);
    }
    if (method === 'POST' && req.headers.origin !== origin) throw new Problem(403, '操作来源不匹配。');
    if (method === 'POST' && path === '/api/login') {
      const now = Date.now();
      const source = tls ? req.socket.remoteAddress : 'loopback';
      const previous = failedLogins.get(source);
      if (previous?.until > now && previous.count >= 12) throw new Problem(429, '尝试次数过多，请一分钟后再试。');
      const { key } = await jsonBody(req);
      if (typeof key !== 'string' || !timingSafeEqual(hash(key.trim()), pairing.digest)) {
        const failure = failedLogins.get(source);
        if (failure?.until > now) failure.count++;
        else {
          if (failedLogins.size >= 1024) failedLogins.delete(failedLogins.keys().next().value);
          failedLogins.set(source, { count: 1, until: now + 60_000 });
        }
        throw new Problem(401, '配对码不正确。');
      }
      failedLogins.delete(source);
      const until = String(now + lifetime * 1_000);
      return send(res, 200, { ok: true }, { 'set-cookie': cookie(until + '.' + signature(until + '|' + origin), origin) });
    }
    if (!path.startsWith('/api/')) throw new Problem(404, '页面不存在。');
    if (method === 'GET' && path === '/api/auth') return send(res, 200, { authenticated: signedIn(req, origin) });
    if (!signedIn(req, origin)) throw new Problem(401, '请重新配对。');
    const generation = pairingGeneration;
    if (method === 'POST' && path === '/api/logout') {
      return send(res, 200, { ok: true }, { 'set-cookie': cookie('', origin, 0) });
    }
    if (method === 'GET' && path === '/api/sessions') {
      const [list, catalog] = await Promise.all([
        call('session/list', { _request: {} }),
        workspaceBaseline().catch(() => null),
      ]);
      ensurePairingGeneration(generation);
      const items = list.items.filter(item => item.origin !== 'subagent').map(item => ({
        id: item.sessionId, title: sessionTitle(item.projections?.values), cwd: item.cwd,
        updatedAt: item.updatedAt, running: item.running, blank: item.blank,
      }));
      const workspaces = catalog?.items.map(workspace => ({
        id: workspace.workspaceId, title: workspace.title, path: workspace.path, sessionIds: workspace.sessionIds,
      })) ?? [];
      return send(res, 200, {
        items, workspaces, workspaceStatus: catalog ? 'ready' : 'unavailable',
        archivedSessionIds: catalog?.archivedSessionIds ?? [],
      });
    }
    if (method === 'POST' && path === '/api/sessions') {
      const { id, workspaceId } = await jsonBody(req);
      ensurePairingGeneration(generation);
      if (!uuid(id)) throw new Problem(400, '新会话编号无效。');
      if (workspaceId !== undefined && !validId(workspaceId)) throw new Problem(400, '工作区编号无效。');
      const location = workspaceId === undefined ? (defaultWorkspace ? { cwd: defaultWorkspace } : {}) : { workspaceId };
      const result = await call('session/create', { request: { sessionId: id, ...location } });
      ensurePairingGeneration(generation);
      return send(res, 201, { id: result.sessionId });
    }
    const match = /^\/api\/sessions\/([^/]+)\/(events|history|messages|stop)$/u.exec(path);
    if (!match) throw new Problem(404, '操作不存在。');
    const [, id, action] = match;
    if (!validId(id)) throw new Problem(400, '会话编号无效。');
    if (method === 'GET' && action === 'events') return stream(res, id);
    if (method === 'GET' && action === 'history') {
      const before = url.searchParams.get('before');
      const through = url.searchParams.get('through');
      if (![before, through].every(value => value && /^\d{1,12}$/u.test(value)) || Number(before) > Number(through)) {
        throw new Problem(400, '历史位置无效。');
      }
      const result = await page(id, Number(before), Number(through));
      ensurePairingGeneration(generation);
      return send(res, 200, result);
    }
    if (method === 'POST' && action === 'messages') {
      const { text, requestId, timeZone } = await jsonBody(req);
      ensurePairingGeneration(generation);
      if (typeof text !== 'string' || !text.trim() || text.length > 30_000 || !uuid(requestId)) {
        throw new Problem(400, '请输入 1 至 30,000 个字符。');
      }
      let clientTimeZone;
      if (typeof timeZone === 'string' && timeZone.length < 100) {
        try { clientTimeZone = new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone; } catch {}
      }
      const result = await call('session/prompt', { request: {
        sessionId: id, requestId, mode: 'queue', content: [{ type: 'text', text }],
        ...(clientTimeZone ? { clientTimeZone } : {}),
      } });
      ensurePairingGeneration(generation);
      return send(res, 202, { accepted: result.accepted === true });
    }
    if (method === 'POST' && action === 'stop') {
      const result = await call('session/cancel', { request: { sessionId: id } });
      ensurePairingGeneration(generation);
      return send(res, 200, { accepted: result.accepted === true });
    }
    throw new Problem(405, '请求方法不受支持。');
  }

  const handle = (req, res) => {
    route(req, res).catch(error => {
      if (res.headersSent) return res.end();
      if (!(error instanceof Problem)) console.error('DSH Mobile request failed:', error.name);
      send(res, error.status || 500, {
        message: error instanceof Problem ? error.message : '手机控制服务发生错误。',
        code: error.code,
      });
    });
  };
  const options = { requestTimeout: 25_000 };
  const server = tls
    ? createHttpsServer({ ...options, ...tls, minVersion: 'TLSv1.2', handshakeTimeout: 8_000, headersTimeout: 10_000 }, handle)
    : createServer(options, handle);
  if (tls) server.maxConnections = 48;

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port, host, ipv6Only: Boolean(tls) }, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  let stopped;
  return {
    get pairingCode() { return pairing.code; },
    rotatePairing() {
      rotation ??= replacePairing().finally(() => { rotation = undefined; });
      return rotation;
    },
    ...(directOrigin ? { url: directOrigin + '/' } : {}),
    stop() {
      stopped ??= new Promise((resolve, reject) => {
        server.close(error => { if (error) reject(error); else resolve(); });
        server.closeAllConnections();
      });
      return stopped;
    },
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const service = await startMobileServer();
    console.log('DSH 手机控制服务  ' + localUrl);
    if (process.argv.includes('--show-code')) console.log('配对码  ' + service.pairingCode);
    console.log('关闭此窗口即可停止服务。');
  } catch (error) {
    console.error(error.code === 'EADDRINUSE' ? '该端口已被占用，可能已有手机控制服务在运行。' : error.message);
    process.exitCode = 1;
  }
}
