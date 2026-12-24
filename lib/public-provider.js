/**
 * Public tunnel providers for machines that cannot accept inbound connections.
 *
 * These providers spawn a well-known tunnel client that dials out to a public
 * service and reports an HTTPS URL. They complement the self-hosted relay
 * protocol in tunnel.js, which needs a machine with a public address.
 */

import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { tmpdir } from 'node:os';
import http from 'node:http';
import { ensureCpolarBinary } from './cpolar-runtime.js';

const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

export const PROVIDERS = ['relay', 'ssh', 'cloudflared', 'cpolar'];

function stripAnsi(text) {
  return String(text).replace(ANSI, '');
}

function defaultSshPath() {
  if (process.platform === 'win32') {
    const candidate = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe');
    if (existsSync(candidate)) return candidate;
  }
  return 'ssh';
}

function defaultCloudflaredPath() {
  const name = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const bundled = join(PACKAGE_DIR, 'tools', name);
  if (existsSync(bundled)) return bundled;
  return name;
}

function defaultCpolarPath() {
  const bundled = join(PACKAGE_DIR, 'tools', 'cpolar', 'extracted', 'cpolar', process.platform === 'win32' ? 'cpolar.exe' : 'cpolar');
  if (existsSync(bundled)) return bundled;
  return 'cpolar';
}

/**
 * Shared process lifecycle: start, parse a public URL, reconnect with
 * exponential backoff, and report state changes. Subclasses define the argv
 * and how to spot the URL in the child's output.
 */
class ProviderProcess {
  constructor(options, tunnel) {
    this.options = options;
    this.tunnel = tunnel;
    this.child = null;
    this.url = null;
    this.state = 'stopped';
    this.error = null;
    this.stopped = true;
    this.timer = null;
    this.generation = 0;
    this.delay = options.reconnectMinMs ?? 3000;
    this.maxDelay = options.reconnectMaxMs ?? 60_000;
  }

  getState() {
    return {
      name: this.tunnel.name,
      provider: this.tunnel.provider,
      state: this.state,
      url: this.url,
      error: this.error,
    };
  }

  emit() {
    try { this.options.onChange?.(this.getState()); } catch { /* listener errors must not kill the child */ }
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    this.generation += 1;
    clearTimeout(this.timer);
    this.timer = null;
    this.killChild();
    this.url = null;
    this.error = null;
    this.state = 'stopped';
    this.emit();
  }

  killChild() {
    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null) return;
    try { child.kill(); } catch { /* already gone */ }
  }

  async connect() {
    if (this.stopped) return;
    const generation = ++this.generation;
    this.state = 'connecting';
    this.url = null;
    this.error = null;
    this.emit();
    let spec;
    try {
      if (typeof this.prepare === 'function') await this.prepare(generation);
      if (this.generation !== generation || this.stopped) return;
      spec = this.command();
    } catch (error) {
      this.state = 'error';
      this.error = error.message;
      this.emit();
      this.scheduleReconnect();
      return;
    }
    let child;
    try {
      child = spawn(spec.command, spec.args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env, ...(spec.env ?? {}) },
      });
    } catch (error) {
      this.state = 'error';
      this.error = error.message;
      this.emit();
      this.scheduleReconnect();
      return;
    }
    this.child = child;
    this.buffer = '';
    const feed = chunk => this.consume(generation, chunk);
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', feed);
    child.stderr?.on('data', feed);
    child.once('error', error => {
      if (this.generation !== generation) return;
      this.error = error.code === 'ENOENT' ? `tunnel client not found: ${spec.command}` : error.message;
      this.onExit(generation);
    });
    child.once('exit', () => this.onExit(generation));
  }

  onExit(generation) {
    if (this.generation !== generation) return;
    if (this.child) { this.child = null; }
    if (this.stopped) return;
    this.url = null;
    this.state = 'reconnecting';
    this.emit();
    this.scheduleReconnect();
  }

  scheduleReconnect() {
    if (this.stopped) return;
    clearTimeout(this.timer);
    const delay = this.delay;
    this.delay = Math.min(delay * 2, this.maxDelay);
    this.timer = setTimeout(() => this.connect(), delay);
    this.emit();
  }

  consume(generation, chunk) {
    if (this.generation !== generation) return;
    this.buffer += stripAnsi(chunk);
    let newline;
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, '');
      this.buffer = this.buffer.slice(newline + 1);
      if (line.length > 0) this.onLine(line);
    }
  }

  onLine(line) {
    if (line.trim().length > 0) this.lastLine = line;
    const url = this.extractUrl(line);
    if (url) this.publishUrl(url);
  }

  publishUrl(url) {
    if (this.url === url && this.state === 'active') return;
    this.url = url;
    this.state = 'active';
    this.error = null;
    this.delay = this.options.reconnectMinMs ?? 3000;
    this.emit();
  }

  extractUrl(line) {
    for (const pattern of this.urlPatterns()) {
      const match = pattern.exec(line);
      if (match) return match[1] ?? match[0];
    }
    return null;
  }

  urlPatterns() { return []; }

  command() { throw new Error('not implemented'); }

  /** Most useful error line from recent output. */
  describeFailure() {
    return this.lastLine ? stripAnsi(this.lastLine).trim().slice(0, 200) : null;
  }
}

/**
 * SSH reverse tunnel to a public SSH relay such as localhost.run.
 * `ssh -R 80:<localHost>:<localPort> nokey@localhost.run` prints a random
 * https://<id>.lhr.life URL that forwards to the local target.
 */
export class SshPublicProvider extends ProviderProcess {
  urlPatterns() {
    if (this.options.sshUrlPattern) {
      try { return [new RegExp(this.options.sshUrlPattern, 'i')]; } catch { /* ignore invalid custom pattern */ }
    }
    return [
      /tunneled with tls termination,\s*(https:\/\/[^\s]+)/i,
      /\b(https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.(?:lhr\.life|loca\.lt|trycloudflare\.com|serveo\.net|loca\.run))\b/i,
    ];
  }

  command() {
    const executable = this.options.sshPath || defaultSshPath();
    const port = Number(this.options.sshPort) || 22;
    const user = this.options.sshUser || 'nokey';
    const host = this.options.sshHost || 'localhost.run';
    const remotePort = this.options.sshRemotePort || 80;
    const args = [
      '-T',
      '-o', 'StrictHostKeyChecking=no',
      '-o', `UserKnownHostsFile=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`,
      '-o', 'ServerAliveInterval=30',
      '-o', 'ServerAliveCountMax=3',
      '-o', 'ExitOnForwardFailure=yes',
      '-o', 'ConnectTimeout=20',
      '-p', String(port),
      '-R', `${remotePort}:${this.tunnel.localHost || '127.0.0.1'}:${this.tunnel.localPort}`,
      `${user}@${host}`,
    ];
    return { command: executable, args };
  }
}

/**
 * Cloudflare Quick Tunnel (trycloudflare.com): no account, random URL while
 * the cloudflared process runs. Requires the cloudflared executable.
 */
export class CloudflaredPublicProvider extends ProviderProcess {
  urlPatterns() {
    return [/\b(https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.trycloudflare\.com)\b/i];
  }

  onLine(line) {
    const match = /(?:failed|error|ERR)\b.*?(.*)/i.exec(line);
    super.onLine(line);
    if (!this.url && match && /429|403|502|503|unauthorized|failed|error/i.test(line)) {
      this.error = line.trim().slice(0, 200);
    }
  }

  command() {
    const executable = this.options.cloudflaredPath || defaultCloudflaredPath();
    const target = `http://${this.tunnel.localHost || '127.0.0.1'}:${this.tunnel.localPort}`;
    return {
      command: executable,
      args: ['tunnel', '--url', target, '--no-autoupdate', '--loglevel', 'info'],
    };
  }
}

function freeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

/**
 * Cpolar official client provider. It uses the user's own Cpolar account
 * authtoken and Cpolar's public relay nodes. The client is spawned per tunnel;
 * the public URL is read from cpolar's local inspect API (/api/tunnels) and as
 * a fallback from its log output.
 */
export class CpolarPublicProvider extends ProviderProcess {
  constructor(options, tunnel) {
    super(options, tunnel);
    this.inspectPort = null;
    this.inspectTimer = null;
    this.executable = null;
  }

  urlPatterns() {
    return [
      /\b(https?:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.cpolar\.(?:cn|top|io|com)(?::\d+)?)/i,
    ];
  }

  async prepare() {
    // The official client is downloaded and installed per user on first use.
    // A user-supplied cpolarPath is respected as-is and never replaced.
    if (!this.options.cpolarPath) {
      this.executable = await ensureCpolarBinary({
        installDir: this.options.cpolarInstallDir,
        logger: this.options.logger,
      });
    }
    if (!this.inspectPort) this.inspectPort = await freeLoopbackPort();
    if (this.inspectTimer) clearInterval(this.inspectTimer);
    this.inspectTimer = setInterval(() => this.pollInspect(), 1000);
  }

  pollInspect() {
    if (this.stopped || !this.inspectPort || this.url) return;
    const request = http.get({ host: '127.0.0.1', port: this.inspectPort, path: '/api/tunnels', timeout: 1500 }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { if (body.length < 65536) body += chunk; });
      response.on('end', () => {
        if (this.stopped) return;
        try {
          const data = JSON.parse(body);
          const tunnels = Array.isArray(data?.tunnels) ? data.tunnels : Array.isArray(data) ? data : [];
          for (const item of tunnels) {
            const url = item?.public_url ?? item?.PublicUrl ?? item?.url;
            if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
              this.publishUrl(url);
              break;
            }
          }
        } catch { /* inspect endpoint not ready yet */ }
      });
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => { /* child not ready or inspect disabled */ });
  }

  onLine(line) {
    super.onLine(line);
    if (!this.url && /(?:level=error|Failed to authenticate|authToken auth failed|invalid.*token)/i.test(line)) {
      this.error = stripAnsi(line).replace(/^time="[^"]*"\s*/, '').trim().slice(0, 240);
    }
  }

  onExit(generation) {
    if (this.inspectTimer) { clearInterval(this.inspectTimer); this.inspectTimer = null; }
    super.onExit(generation);
  }

  stop() {
    if (this.inspectTimer) { clearInterval(this.inspectTimer); this.inspectTimer = null; }
    super.stop();
  }

  command() {
    const token = String(this.options.cpolarAuthtoken ?? '').trim();
    if (!token) {
      throw new Error('Cpolar authtoken is not configured. Get it from the Cpolar dashboard and set cpolarAuthtoken in the plugin config.');
    }
    const executable = this.options.cpolarPath || this.executable || defaultCpolarPath();
    const configFile = join(tmpdir(), 'dsh-tunnel-cpolar.yml');
    try {
      if (!existsSync(configFile)) writeFileSync(configFile, "authtoken: ''\ntunnels: {}\n", 'utf8');
    } catch { /* cpolar will report its own config error */ }
    const target = `${this.tunnel.localHost || '127.0.0.1'}:${this.tunnel.localPort}`;
    const args = [
      'http', target,
      `-authtoken=${token}`,
      '-log=stdout',
      '-log-level=INFO',
      `-inspect-addr=127.0.0.1:${this.inspectPort || 4040}`,
      `-config=${configFile}`,
      '-daemon=off',
    ];
    if (this.options.cpolarRegion) args.push(`-region=${this.options.cpolarRegion}`);
    const subdomain = String(this.tunnel.subdomain ?? '').trim();
    const hostname = String(this.tunnel.hostname ?? '').trim();
    if (hostname) args.push(`-hostname=${hostname}`);
    else if (subdomain) args.push(`-subdomain=${subdomain}`);
    return { command: executable, args };
  }
}

export function createPublicProvider(tunnel, options = {}) {
  if (tunnel.provider === 'ssh') {
    return new SshPublicProvider(options, tunnel);
  }
  if (tunnel.provider === 'cloudflared') {
    return new CloudflaredPublicProvider(options, tunnel);
  }
  if (tunnel.provider === 'cpolar') {
    return new CpolarPublicProvider(options, tunnel);
  }
  throw new Error(`unknown public provider "${tunnel.provider}"`);
}
