/**
 * Cpolar client bootstrap.
 *
 * The plugin is installed on both Windows and macOS. When no Cpolar client is
 * already available, download the official archive for the current platform,
 * extract it with the operating system's built-in tools, and place the binary
 * in the user's DSH profile. No system-wide installation or admin rights are
 * required.
 */

import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readdirSync, statSync, chmodSync, copyFileSync, renameSync, rmSync, mkdtempSync } from 'node:fs';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import https from 'node:https';

const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)));

export const CPOLAR_VERSION = '3.3.12';
export const CPOLAR_WEBSITE = 'https://www.cpolar.com/';
const RELEASE_BASE = `https://www.cpolar.com/static/downloads/releases/${CPOLAR_VERSION}`;
const DOWNLOAD_HOSTS = new Set(['www.cpolar.com', 'cpolar.com']);
const inflight = new Map();

/** Official Cpolar client archive for this OS and CPU architecture. */
export function cpolarDownloadUrl(platform = process.platform, arch = process.arch) {
  switch (`${platform}-${arch}`) {
    case 'win32-x64':
    case 'win32-arm64':
      return `${RELEASE_BASE}/cpolar-stable-windows-amd64-setup.zip`;
    case 'win32-ia32':
      return `${RELEASE_BASE}/cpolar-stable-windows-386-setup.zip`;
    case 'darwin-x64':
      return `${RELEASE_BASE}/cpolar-stable-darwin-amd64.zip`;
    case 'darwin-arm64':
      return `${RELEASE_BASE}/cpolar-stable-darwin-arm64.zip`;
    default:
      throw new Error(`Automatic Cpolar installation is not supported on ${platform}/${arch}`);
  }
}

export function cpolarExecutableName(platform = process.platform) {
  return platform === 'win32' ? 'cpolar.exe' : 'cpolar';
}

/** Per-user, versioned install directory; it lives beside the plugin state. */
export function defaultCpolarInstallDir(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  const base = env.DSH_PROFILE_DIR || join(home, '.dsh');
  return join(base, 'dsh-tunnel', 'cpolar', CPOLAR_VERSION);
}

/** Binary bundled with the local development checkout, when present. */
export function bundledCpolarPath(platform = process.platform, packageDir = PACKAGE_DIR) {
  return join(packageDir, 'tools', 'cpolar', 'extracted', 'cpolar', cpolarExecutableName(platform));
}

function findOnPath(name, envPath = '', platform = process.platform) {
  const directories = String(envPath || '').split(delimiter).filter(Boolean);
  if (platform === 'darwin') {
    for (const dir of ['/opt/homebrew/bin', '/usr/local/bin']) {
      if (!directories.includes(dir)) directories.push(dir);
    }
  }
  const extensions = platform === 'win32'
    ? String(process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];
  for (const dir of directories) {
    for (const extension of extensions) {
      const candidate = join(dir, platform === 'win32' && !/\.exe$/i.test(name) ? `${name}${extension}` : name);
      try {
        if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
      } catch { /* unreadable PATH entry */ }
    }
  }
  return null;
}

/**
 * Locate an existing client without touching the network.
 * Returns `{ path, source }` or null.
 */
export function resolveCpolarBinary(options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (options.cpolarPath) return { path: options.cpolarPath, source: 'configured' };
  const installDir = options.installDir || defaultCpolarInstallDir({ env, platform, home: options.home });
  const managed = join(installDir, cpolarExecutableName(platform));
  try {
    if (existsSync(managed)) return { path: managed, source: 'managed' };
  } catch { /* ignore unreadable install dir */ }
  const bundled = options.bundledPath === undefined
    ? bundledCpolarPath(platform, options.packageDir)
    : options.bundledPath;
  try {
    if (bundled && existsSync(bundled)) return { path: bundled, source: 'bundled' };
  } catch { /* ignore unreadable bundled path */ }
  const onPath = findOnPath(cpolarExecutableName(platform), env.PATH ?? env.Path ?? '', platform);
  if (onPath) return { path: onPath, source: 'path' };
  return null;
}

function findFileRecursive(root, predicate, depth = 0) {
  if (depth > 8) return null;
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return null; }
  for (const entry of entries) {
    const candidate = join(root, entry.name);
    if (entry.isFile() && predicate(entry.name, candidate)) return candidate;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = findFileRecursive(join(root, entry.name), predicate, depth + 1);
    if (found) return found;
  }
  return null;
}

/** Download a trusted Cpolar release to a local file, following official redirects only. */
export function downloadCpolarArchive(url, destination, redirects = 5) {
  return new Promise((resolveDownload, reject) => {
    let target;
    try { target = new URL(url); } catch { reject(new Error('invalid Cpolar download URL')); return; }
    if (target.protocol !== 'https:' || !DOWNLOAD_HOSTS.has(target.hostname)) {
      reject(new Error('refusing a Cpolar download from an untrusted host'));
      return;
    }
    const request = https.get(target, {
      timeout: 120_000,
      headers: { 'user-agent': `dsh-tunnel/${CPOLAR_VERSION}` },
    }, response => {
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
        response.resume();
        if (redirects <= 0) { reject(new Error('too many redirects while downloading Cpolar')); return; }
        let next;
        try { next = new URL(response.headers.location, target); } catch { reject(new Error('invalid Cpolar redirect')); return; }
        if (next.protocol !== 'https:' || !DOWNLOAD_HOSTS.has(next.hostname)) {
          reject(new Error('refusing a Cpolar redirect to an untrusted host'));
          return;
        }
        downloadCpolarArchive(next.href, destination, redirects - 1).then(resolveDownload, reject);
        return;
      }
      if (status !== 200) {
        response.resume();
        reject(new Error(`Cpolar download failed with HTTP ${status}`));
        return;
      }
      const output = createWriteStream(destination);
      pipeline(response, output).then(() => {
        const size = statSync(destination).size;
        if (size < 100_000) reject(new Error(`Cpolar download is unexpectedly small (${size} bytes)`));
        else resolveDownload(destination);
      }, reject);
    });
    request.on('timeout', () => request.destroy(new Error('Cpolar download timed out')));
    request.on('error', reject);
  });
}

function runCommand(command, args, options = {}) {
  return new Promise((resolveCommand, reject) => {
    let child;
    try {
      child = spawn(command, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        windowsVerbatimArguments: Boolean(options.windowsVerbatimArguments),
      });
    } catch (error) { reject(error); return; }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolveCommand(value);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      finish(new Error(`${basename(command)} timed out`));
    }, options.timeoutMs ?? 180_000);
    child.stdout?.on('data', chunk => { if (stdout.length < 8192) stdout += chunk; });
    child.stderr?.on('data', chunk => { if (stderr.length < 8192) stderr += chunk; });
    child.once('error', error => finish(error));
    child.once('exit', (code, signal) => {
      if (code === 0) finish(null, { stdout, stderr });
      else finish(new Error(`${basename(command)} exited with ${code ?? signal}: ${(stderr || stdout).trim().slice(0, 300)}`));
    });
  });
}

async function extractWindows(archive, extractDir, tempRoot, runner) {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const tar = join(systemRoot, 'System32', 'tar.exe');
  await runner(existsSync(tar) ? tar : 'tar', ['-xf', archive, '-C', extractDir]);
  const msi = findFileRecursive(extractDir, name => name.toLowerCase().endsWith('.msi'));
  if (!msi) throw new Error('The downloaded Cpolar archive did not contain a Windows installer');
  const msiTarget = join(tempRoot, 'msi');
  mkdirSync(msiTarget, { recursive: true });
  // Administrative install (/a) only unpacks the MSI into our temp directory;
  // it does not register a system service or require administrator rights.
  // msiexec requires the property value (not the whole property=value token)
  // to be quoted when TARGETDIR contains spaces, so pass a verbatim command
  // line with explicit quotes on both paths.
  const quoted = value => `"${String(value).replace(/"/g, '')}"`;
  await runner('msiexec.exe', ['/a', quoted(msi), '/qn', `TARGETDIR=${quoted(msiTarget)}`], {
    timeoutMs: 180_000,
    windowsVerbatimArguments: true,
  });
  const binary = findFileRecursive(msiTarget, name => name.toLowerCase() === 'cpolar.exe');
  if (!binary) throw new Error('The downloaded Cpolar installer did not contain cpolar.exe');
  return binary;
}

async function extractMac(archive, extractDir, runner) {
  await runner('/usr/bin/ditto', ['-x', '-k', archive, extractDir]);
  const binary = findFileRecursive(extractDir, name => name === 'cpolar');
  if (!binary) throw new Error('The downloaded Cpolar archive did not contain the cpolar executable');
  return binary;
}

async function installCpolar(options) {
  const platform = options.platform;
  const arch = options.arch;
  const installDir = options.installDir;
  const url = options.url || cpolarDownloadUrl(platform, arch);
  const logger = options.logger ?? (() => {});
  const runner = options.runCommand ?? runCommand;
  const download = options.download ?? downloadCpolarArchive;
  const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-cpolar-'));
  const archive = join(tempRoot, 'cpolar.zip');
  const extractDir = join(tempRoot, 'extracted');
  mkdirSync(extractDir, { recursive: true });
  try {
    logger(`Cpolar client not found; downloading ${CPOLAR_VERSION} from ${url}`);
    await download(url, archive);
    let source;
    if (platform === 'win32') source = await extractWindows(archive, extractDir, tempRoot, runner);
    else if (platform === 'darwin') source = await extractMac(archive, extractDir, runner);
    else throw new Error(`Automatic Cpolar installation is not supported on ${platform}`);

    mkdirSync(installDir, { recursive: true });
    const target = join(installDir, cpolarExecutableName(platform));
    if (!existsSync(target)) {
      const staged = `${target}.${process.pid}.tmp`;
      copyFileSync(source, staged);
      if (platform !== 'win32') chmodSync(staged, 0o755);
      renameSync(staged, target);
    }
    if (platform !== 'win32') {
      try { chmodSync(target, 0o755); } catch { /* best effort */ }
      // Remove Gatekeeper quarantine when an OS tool added it. Ignore failures.
      await runner('/usr/bin/xattr', ['-d', 'com.apple.quarantine', target], { timeoutMs: 10_000 }).catch(() => {});
    }
    logger(`Cpolar client ${CPOLAR_VERSION} installed at ${target}`);
    return target;
  } finally {
    try { rmSync(tempRoot, { recursive: true, force: true }); } catch { /* best effort cleanup */ }
  }
}

/**
 * Return a usable Cpolar executable path, installing it on first use when
 * needed. Concurrent callers for the same install directory share one task.
 */
export function ensureCpolarBinary(options = {}) {
  const existing = resolveCpolarBinary(options);
  if (existing) return Promise.resolve(existing.path);
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const installDir = resolve(options.installDir || defaultCpolarInstallDir(options));
  const key = `${platform}:${arch}:${installDir}`;
  if (inflight.has(key)) return inflight.get(key);
  const task = installCpolar({ ...options, platform, arch, installDir }).finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, task);
  return task;
}
