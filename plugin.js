import { localUrl, mobilePort, startDirectMobileServer, startMobileServer } from './server.mjs';
import { directAddress, directCertificateExists, directUrl } from './direct.mjs';
import { privateEndpoint } from './tailscale.mjs';

export const name = 'dsh-mobile-control-local';
export const inject = ['connection'];

const apiPath = '/api/mobile-control.local';
const actionHeader = 'x-dsh-mobile-action';

function response(data, status = 200) {
  return Response.json(data, { status, headers: { 'cache-control': 'no-store' } });
}

const permittedActions = new Set([
  'start', 'stop', 'reveal', 'direct-start', 'direct-stop', 'direct-reveal',
  'rotate-pairing', 'direct-rotate-pairing',
]);

export function apply(ctx) {
  let service;
  let direct;
  let disposed = false;
  let runningAction = Promise.resolve();

  async function directAccess() {
    const address = directAddress();
    if (direct) return { state: direct.url === (address && directUrl(address)) ? 'running' : 'address-changed', url: direct.url };
    if (!address) return { state: 'no-address' };
    if (!(await directCertificateExists())) return { state: 'no-certificate' };
    return { state: 'off' };
  }

  async function stopDirect() {
    if (!direct) return;
    await direct.stop();
    direct = undefined;
  }

  function run(action) {
    const operation = runningAction.then(async () => {
      if (disposed) return response({ error: 'inactive' }, 409);
      if (action.endsWith('reveal')) {
        const target = action === 'reveal' ? service : direct;
        return target ? response({ pairingCode: target.pairingCode }) : response({ error: 'inactive' }, 409);
      }
      if (action.endsWith('rotate-pairing')) {
        const target = action === 'rotate-pairing' ? service : direct;
        if (!target) return response({ error: 'inactive' }, 409);
        await target.rotatePairing();
        return response({ ok: true });
      }
      if (action === 'start') service ??= await startMobileServer();
      if (action === 'stop' && service) {
        await stopDirect();
        await service.stop();
        service = undefined;
      }
      if (action === 'direct-start') {
        if (!service) return response({ error: 'inactive' }, 409);
        direct ??= await startDirectMobileServer();
      }
      if (action === 'direct-stop') await stopDirect();
      return response({ running: Boolean(service), directAccess: await directAccess() });
    });
    runningAction = operation.catch(() => {});
    return operation;
  }

  ctx.effect(() => async () => {
    disposed = true;
    await runningAction;
    await Promise.all([stopDirect(), service?.stop()]);
  }, 'mobile control: listener lifetime');

  ctx.connection.fetch.register({
    path: apiPath,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    async fetch(request) {
      const url = new URL(request.url);
      if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/iu.test(request.headers.get('host') ?? '')
          || request.headers.has('x-forwarded-host') || request.headers.has('x-forwarded-proto')) {
        return response({ error: 'desktop-only' }, 403);
      }
      if (request.method === 'GET') {
        const [privateAccess, ipv6] = await Promise.all([privateEndpoint(mobilePort), directAccess()]);
        return response({ running: Boolean(service), localUrl, privateAccess, directAccess: ipv6 });
      }
      const action = url.searchParams.get('action');
      if (request.headers.get(actionHeader) !== '1' || !permittedActions.has(action)) {
        return response({ error: 'invalid-action' }, 403);
      }
      try {
        return await run(action);
      } catch (error) {
        if (['direct-unavailable', 'direct-certificate', 'acl-unhardened'].includes(error.code)) return response({ error: error.code }, 409);
        if (action === 'direct-start' && error.code === 'EADDRINUSE') return response({ error: 'direct-port-in-use' }, 409);
        if (error.code !== 'EADDRINUSE') ctx.logger.warn('Listener operation failed (%s)', error.code || error.name);
        return response({ error: error.code === 'EADDRINUSE' ? 'port-in-use' : 'service-error' }, 409);
      }
    },
  });
}


