import {randomUUID} from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, renameSync, unlinkSync, writeFileSync
} from 'node:fs';
import {dirname, join} from 'node:path';
import {spawnSync} from 'node:child_process';

const windows = process.platform === 'win32';
export const accountId = /^[a-z][a-z0-9-]{0,63}$/;
export const keyPattern = /^pb_[A-Za-z0-9_-]{32,512}$/;

const acl = String.raw`
$ErrorActionPreference = 'Stop'
$path = [Console]::In.ReadToEnd()
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
if ([System.IO.Directory]::Exists($path)) {
  $acl = [System.IO.Directory]::GetAccessControl($path)
} else {
  $acl = [System.IO.File]::GetAccessControl($path)
}
if ($acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne $user.Value) { exit 1 }
`;
const restrict = String.raw`
$acl.SetAccessRuleProtection($true, $false)
foreach ($rule in $acl.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier])) {
  $acl.RemoveAccessRuleSpecific($rule)
}
$rule = [System.Security.AccessControl.FileSystemAccessRule]::new(
  $user, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'
)
$acl.AddAccessRule($rule)
[System.IO.Directory]::SetAccessControl($path, $acl)
`;
const verifyAcl = String.raw`
$rules = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
foreach ($rule in $rules) {
  if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -ne $user.Value) { exit 1 }
}
`;

function powershell(command, input, message) {
  const executable = join(process.env.SystemRoot || 'C:\\Windows',
    'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = '[Console]::InputEncoding = [Text.Encoding]::UTF8; ' + command;
  const result = spawnSync(executable, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64')
  ], {input, encoding: 'utf8', windowsHide: true, timeout: 20000});
  if (result.status !== 0) throw Error(message);
  return result.stdout.trim();
}

function dpapi(method, data) {
  const command = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser
$result = [System.Security.Cryptography.ProtectedData]::${method}($bytes, $null, $scope)
[Console]::Out.Write([Convert]::ToBase64String($result))
`;
  return powershell(command, data, 'Windows could not access the current user’s Postbox credential.');
}

export function seal(key) {
  if (!keyPattern.test(key)) throw Error('Invalid Postbox credential format.');
  if (!windows) return key;
  return dpapi('Protect', Buffer.from(key, 'utf8').toString('base64'));
}

export function unseal(secret) {
  if (typeof secret !== 'string') throw Error('Invalid Postbox profile.');
  const key = windows ? Buffer.from(dpapi('Unprotect', secret), 'base64').toString('utf8') : secret;
  if (!keyPattern.test(key)) throw Error('Invalid Postbox credential format.');
  return key;
}

function checkMode(stat, isDirectory) {
  if (!(isDirectory ? stat.isDirectory() : stat.isFile()) || stat.isSymbolicLink())
    throw Error('Use a regular private file or directory.');
  if (!windows && (Number(stat.uid) !== process.getuid() || (Number(stat.mode) & 0o077)))
    throw Error('Postbox files and the profile directory must be accessible only to their owner.');
}

function checkFileAcl(path) {
  if (windows) powershell(acl + verifyAcl, path, 'Use an owner-only Postbox file or profile directory.');
}

export function readPrivate(path) {
  const before = lstatSync(path, {bigint: true});
  checkMode(before, false);
  checkFileAcl(path);
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const after = fstatSync(fd, {bigint: true});
    checkMode(after, false);
    // Windows lstat can return an unknown volume number even on a regular file.
    if (before.ino !== after.ino || (before.dev && before.dev !== after.dev))
      throw Error('The Postbox file changed while opening it.');
    if (after.size > 1024 * 1024) throw Error('The Postbox file is too large.');
    return readFileSync(fd, 'utf8').replace(/^\uFEFF/, '');
  } finally {
    closeSync(fd);
  }
}

function privateDirectory(path, create) {
  const dir = dirname(path);
  if (create) {
    const created = mkdirSync(dir, {recursive: true, mode: 0o700});
    if (created && windows)
      powershell(acl + restrict, dir, 'Could not create an owner-only Postbox profile directory.');
  }
  checkMode(lstatSync(dir), true);
  checkFileAcl(dir);
}

export function readProfile(path) {
  privateDirectory(path, false);
  const state = JSON.parse(readPrivate(path));
  if (state.version !== 1 || !accountId.test(state.id ?? '') ||
      typeof state.managed !== 'boolean' || state.origin !== httpsOrigin(state.origin))
    throw Error('Invalid Postbox profile.');
  return state;
}

export function httpsOrigin(value) {
  let target;
  try { target = new URL(value); } catch { throw Error('Use an exact HTTPS origin for Postbox.'); }
  if (target.protocol !== 'https:' || ![target.origin, target.origin + '/'].includes(value))
    throw Error('Use an exact HTTPS origin for Postbox.');
  return target.origin;
}

export function saveProfile(path, state) {
  const temp = join(dirname(path), '.postbox-' + randomUUID() + '.tmp');
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, JSON.stringify(state) + '\n');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
}

export function profileExists(path) {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return false;
  }
}

export async function withProfileLock(path, action) {
  privateDirectory(path, true);
  const lock = path + '.lock';
  let fd;
  try {
    fd = openSync(lock, 'wx', 0o600);
  } catch (error) {
    if (error.code === 'EEXIST') throw Error('A Postbox profile change is in progress or left a recovery lock.');
    throw error;
  }
  try {
    writeFileSync(fd, String(process.pid) + '\n');
    return await action();
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}
