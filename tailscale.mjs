import { stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const executable = join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe');

async function readState(...args) {
  const { stdout } = await runFile(executable, args, { windowsHide: true, timeout: 4_000 });
  return JSON.parse(stdout);
}

export function inspectServe(config, port) {
  const target = 'http://127.0.0.1:' + port;
  for (const [host, rule] of Object.entries(config?.Web ?? {})) {
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net:\d{1,5}$/i.test(host)) continue;
    const url = new URL('https://' + host);
    const proxy = rule?.Handlers?.['/']?.Proxy;
    if (config.AllowFunnel?.[host] || config.TCP?.[url.port || 443]?.HTTPS !== true) continue;
    if (proxy === target || proxy === target + '/') return url.origin;
  }
}

let checking;
export async function privateEndpoint(port) {
  if (!checking) {
    checking = (async () => {
      if (!(await stat(executable).catch(() => null))?.isFile()) return { state: 'missing' };
      try {
        const status = await readState('status', '--json', '--peers=false');
        if (status.BackendState !== 'Running') return { state: 'disconnected' };
        const url = inspectServe(await readState('serve', 'status', '--json'), port);
        return url ? { state: 'configured', url } : { state: 'unconfigured' };
      } catch {
        return { state: 'unavailable' };
      }
    })().finally(() => { checking = undefined; });
  }
  return checking;
}

