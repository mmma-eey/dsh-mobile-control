import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const auditScript = Buffer.from(String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = $env:DSH_MOBILE_ACL_ROOT
$repair = $env:DSH_MOBILE_ACL_REPAIR -eq '1'
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$system = 'S-1-5-18'
$sidType = [Security.Principal.SecurityIdentifier]
$access = [Security.AccessControl.AccessControlSections]::Access

function Test-PrivateAcl($acl, [bool]$folder) {
    $owner = $acl.GetOwner($sidType).Value
    if ($owner -ne $user -and $owner -ne $system) { return $false }
    if ($folder -and !$acl.AreAccessRulesProtected) { return $false }
    $rules = $acl.GetAccessRules($true, $true, $sidType)
    $flags = if ($folder) { 'ContainerInherit, ObjectInherit' } else { 'None' }
    $requiredFlags = [Security.AccessControl.InheritanceFlags]$flags
    $allowed = @($rules | Where-Object {
        $_.AccessControlType -eq 'Allow' -and
        $_.FileSystemRights -eq 'FullControl' -and
        $_.InheritanceFlags -eq $requiredFlags -and
        $_.PropagationFlags -eq 'None'
    } | ForEach-Object { $_.IdentityReference.Value })
    return $rules.Count -eq 2 -and $allowed -contains $user -and $allowed -contains $system
}

$changed = 0
$paths = @($root)
try {
    Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1')
    $directory = Get-Item -LiteralPath $root -Force
    if (!$directory.PSIsContainer -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        'unexpected-path'
        exit
    }
    foreach ($name in @('direct-ca-private.pem', 'access-key.txt', 'direct-access-key.txt')) {
        $path = Join-Path $root $name
        if (Test-Path -LiteralPath $path) { $paths += $path }
    }
    foreach ($path in $paths) {
        $folder = $path -eq $root
        $item = Get-Item -LiteralPath $path -Force
        if ($item.PSIsContainer -ne $folder -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            'unexpected-path'
            exit
        }
        $acl = Get-Acl -LiteralPath $path
        if (Test-PrivateAcl $acl $folder) { continue }
        $owner = $acl.GetOwner($sidType).Value
        if (!$repair -or ($owner -ne $user -and $owner -ne $system)) {
            'unhardened'
            exit
        }
        $flags = if ($folder) { 'OICI' } else { '' }
        $acl.SetSecurityDescriptorSddlForm("D:P(A;$flags;FA;;;$user)(A;$flags;FA;;;SY)", $access)
        Set-Acl -LiteralPath $path -AclObject $acl
        if (!(Test-PrivateAcl (Get-Acl -LiteralPath $path) $folder)) {
            'unhardened'
            exit
        }
        $changed++
    }
    if ($changed) { 'hardened' } else { 'already-private' }
} catch {
    'acl-error'
}
`, 'utf16le').toString('base64');

export async function credentialStoreAcl(directory, { repair = false } = {}) {
  try {
    const root = resolve(directory);
    const created = await mkdir(root, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') return { ok: true, state: 'unsupported' };
    const { stdout } = await execute(
      join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', auditScript],
      {
        env: { ...process.env, DSH_MOBILE_ACL_ROOT: root, DSH_MOBILE_ACL_REPAIR: repair || created ? '1' : '0' },
        timeout: 8_000, windowsHide: true,
      },
    );
    const state = stdout.trim();
    if (state === 'hardened' || state === 'already-private') return { ok: true, state };
    return { ok: false, state: ['unhardened', 'unexpected-path'].includes(state) ? state : 'acl-error' };
  } catch {
    return { ok: false, state: 'acl-error' };
  }
}

export async function requireCredentialStore(directory) {
  const result = await credentialStoreAcl(directory);
  if (!result.ok) {
    const error = new Error('DSH Mobile Control credential directory permissions are not private. Run node direct.mjs --fix-acl.');
    error.code = 'acl-unhardened';
    error.status = 409;
    throw error;
  }
}
