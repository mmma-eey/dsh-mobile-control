import { execFile } from 'node:child_process';
import { randomBytes, X509Certificate } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { credentialStoreAcl, requireCredentialStore } from './winacl.mjs';

export const directPort = 8443;
export const dataDir = process.env.DSH_MOBILE_DATA_DIR || join(process.env.LOCALAPPDATA || homedir(), 'DSH Mobile Control');
const caFile = join(dataDir, 'direct-ca-private.pem');
const execute = promisify(execFile);
let provisioning;

export function directAddress() {
  // Windows gives temporary privacy addresses a /128. Keep the advertised
  // prefix address so the URL survives routine privacy-address rotation.
  const local = Object.values(networkInterfaces()).flat().find(item =>
    item.family === 'IPv6' && !item.internal && item.cidr?.endsWith('/64') && /^[23][0-9a-f]{3}:/iu.test(item.address),
  );
  return local ? new URL('https://[' + local.address + ']/').hostname.slice(1, -1) : undefined;
}

export function directUrl(address) {
  return new URL('https://[' + address + ']:' + directPort + '/').href;
}

async function openssl() {
  if (process.env.DSH_MOBILE_OPENSSL) return process.env.DSH_MOBILE_OPENSSL;
  const gitBinary = join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'mingw64', 'bin', 'openssl.exe');
  return access(gitBinary).then(() => gitBinary, () => 'openssl');
}

async function withCertificateFiles(operation) {
  await mkdir(dataDir, { recursive: true });
  const path = await mkdtemp(join(dataDir, 'cert-'));
  try {
    const binary = await openssl();
    const run = (...args) => execute(binary, args, { cwd: path, timeout: 12_000, windowsHide: true });
    return await operation(run, path);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
}

async function provisionAuthority() {
  await requireCredentialStore(dataDir);
  try {
    return await readFile(caFile, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return withCertificateFiles(async (run, path) => {
    await run('req', '-new', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-noenc',
      '-subj', '/CN=DSH Mobile IPv6 CA', '-days', '1825', '-keyout', 'key.pem', '-out', 'ca.pem',
      '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0', '-addext', 'keyUsage=critical,keyCertSign,cRLSign');
    const certificate = await readFile(join(path, 'ca.pem'), 'utf8');
    const key = await readFile(join(path, 'key.pem'), 'utf8');
    try {
      await writeFile(caFile, certificate + key, { flag: 'wx', mode: 0o600 });
      await requireCredentialStore(dataDir);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    return readFile(caFile, 'utf8');
  });
}

async function certificateAuthority({ create }) {
  if (!create) return readFile(caFile, 'utf8');
  provisioning ??= provisionAuthority().finally(() => { provisioning = undefined; });
  return provisioning;
}

export async function directTls(address) {
  await requireCredentialStore(dataDir);
  const authority = await certificateAuthority({ create: false });
  const ca = new X509Certificate(authority);
  if (!ca.ca || Date.parse(ca.validTo) - Date.now() <= 24 * 60 * 60 * 1000) {
    throw new Error('The direct-connection authority is invalid or expires within one day');
  }
  return withCertificateFiles(async (run, path) => {
    const days = Math.min(365, Math.floor((Date.parse(ca.validTo) - Date.now()) / (24 * 60 * 60 * 1000)));
    await writeFile(join(path, 'extensions.cnf'), [
      'basicConstraints=critical,CA:FALSE',
      'keyUsage=critical,digitalSignature',
      'extendedKeyUsage=serverAuth',
      'subjectAltName=IP:' + address,
    ].join('\n'));
    await run('req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-noenc',
      '-subj', '/CN=DSH Mobile IPv6', '-keyout', 'server.key', '-out', 'server.csr');
    await run('x509', '-req', '-in', 'server.csr', '-CA', caFile, '-CAkey', caFile,
      '-set_serial', '0x' + randomBytes(16).toString('hex'), '-days', String(days),
      '-extfile', 'extensions.cnf', '-out', 'server.pem');
    const [cert, key] = await Promise.all([readFile(join(path, 'server.pem')), readFile(join(path, 'server.key'))]);
    return { cert, key };
  });
}

export function directCertificateExists() {
  return access(caFile).then(() => true, () => false);
}

// Export only the public trust anchor for inclusion in this computer's Android build.
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url && process.argv[2]) {
  const argument = process.argv[2];
  if (argument === '--fix-acl' || argument === '--check-acl') {
    const result = await credentialStoreAcl(dataDir, { repair: argument === '--fix-acl' });
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 1;
  } else {
    const certificate = new X509Certificate(await certificateAuthority({ create: true }));
    await writeFile(resolve(argument), certificate.toString(), { flag: 'wx' });
  }
}
