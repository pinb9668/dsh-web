/**
 * TunnelManager: the single Host-side owner of tunnel state.
 *
 * Both the agent tools and the Web UI call these same methods, so UI actions
 * and tool calls never drift apart. Local tunnel definitions are persisted in
 * a small JSON file in the active profile directory, separate from the user's
 * cordis.patch.yml.
 *
 * A tunnel's `provider` selects how its public URL is obtained:
 *   relay       - the self-hosted protocol in tunnel.js (needs a public server)
 *   ssh         - SSH reverse tunnel to a public SSH relay (localhost.run)
 *   cloudflared - Cloudflare Quick Tunnel (trycloudflare.com, needs cloudflared)
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { TunnelClient, TunnelServer } from './tunnel.js';
import { createPublicProvider, PROVIDERS } from './public-provider.js';
import { defaultCpolarInstallDir, ensureCpolarBinary } from './cpolar-runtime.js';

const MAX_TUNNELS = 50;
const NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const ROLES = new Set(['none', 'client', 'server', 'both']);

/** Show only the first four and last three characters of a secret. */
export function maskSecret(value) {
  const text = String(value ?? '');
  if (!text) return '';
  if (text.length <= 8) return `${text.slice(0, 2)}*****`;
  return `${text.slice(0, 4)}*****${text.slice(-3)}`;
}

export function normalizeConfig(raw = {}) {
  const port = (value, fallback) => {
    const n = Number(value);
    return Number.isInteger(n) && n >= 0 && n <= 65535 ? n : fallback;
  };
  const role = ROLES.has(raw.role) ? raw.role : 'none';
  return {
    role,
    server: String(raw.server ?? '').trim() || '127.0.0.1:7000',
    token: String(raw.token ?? ''),
    tls: Boolean(raw.tls),
    publicHost: String(raw.publicHost ?? 'tunnel.localhost').trim() || 'tunnel.localhost',
    bindHost: String(raw.bindHost ?? '0.0.0.0').trim() || '0.0.0.0',
    bindPort: port(raw.bindPort, 7000),
    publicBindHost: String(raw.publicBindHost ?? raw.bindHost ?? '0.0.0.0').trim() || '0.0.0.0',
    publicHttpPort: port(raw.publicHttpPort, 8080),
    remotePortStart: port(raw.remotePortStart, 20000),
    remotePortEnd: port(raw.remotePortEnd, 20100),
    tlsCert: String(raw.tlsCert ?? ''),
    tlsKey: String(raw.tlsKey ?? ''),
    autoStart: raw.autoStart !== false,
    stateFile: String(raw.stateFile ?? '').trim(),
    // Public tunnel providers
    manageTrustedHosts: raw.manageTrustedHosts !== false,
    sshPath: String(raw.sshPath ?? ''),
    sshHost: String(raw.sshHost ?? 'localhost.run'),
    sshUser: String(raw.sshUser ?? 'nokey'),
    sshPort: Number.isInteger(Number(raw.sshPort)) && Number(raw.sshPort) > 0 ? Number(raw.sshPort) : 22,
    sshRemotePort: Number.isInteger(Number(raw.sshRemotePort)) && Number(raw.sshRemotePort) > 0 ? Number(raw.sshRemotePort) : 80,
    sshUrlPattern: String(raw.sshUrlPattern ?? ''),
    cloudflaredPath: String(raw.cloudflaredPath ?? ''),
    cpolarPath: String(raw.cpolarPath ?? ''),
    cpolarInstallDir: String(raw.cpolarInstallDir ?? ''),
    cpolarAuthtoken: String(raw.cpolarAuthtoken ?? ''),
    cpolarUserAuthtoken: String(raw.cpolarUserAuthtoken ?? ''),
    cpolarRegion: String(raw.cpolarRegion ?? ''),
    reconnectMinMs: Number(raw.reconnectMinMs) > 0 ? Number(raw.reconnectMinMs) : 3000,
    reconnectMaxMs: Number(raw.reconnectMaxMs) > 0 ? Number(raw.reconnectMaxMs) : 60_000,
    tunnels: Array.isArray(raw.tunnels) ? raw.tunnels : [],
  };
}

export function validateTunnel(spec, existingNames = []) {
  if (!spec || typeof spec !== 'object') throw new Error('tunnel specification must be an object');
  const name = String(spec.name ?? '').trim();
  if (!NAME_RE.test(name)) throw new Error('name must be 1-64 ASCII letters, digits, _, or -');
  const provider = PROVIDERS.includes(spec.provider) ? spec.provider : 'relay';
  let protocol = spec.protocol === 'tcp' ? 'tcp' : 'http';
  if (provider !== 'relay') {
    if (protocol === 'tcp') {
      throw new Error('TCP tunnels use the self-hosted relay (provider: relay); public providers forward HTTP(S) only');
    }
    protocol = 'http';
  }
  const localHost = String(spec.localHost ?? '127.0.0.1').trim() || '127.0.0.1';
  if (/\s/.test(localHost)) throw new Error('localHost must not contain whitespace');
  const localPort = Number(spec.localPort);
  if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) {
    throw new Error('localPort must be an integer between 1 and 65535');
  }
  const subdomain = (provider === 'relay' && protocol === 'http') || provider === 'cpolar'
    ? String(spec.subdomain ?? '').trim().toLowerCase()
    : '';
  if (subdomain && !SUBDOMAIN_RE.test(subdomain)) {
    throw new Error('subdomain may contain only lowercase letters, digits, and hyphens');
  }
  const hostname = provider === 'cpolar'
    ? String(spec.hostname ?? '').trim().toLowerCase().replace(/\.$/, '')
    : '';
  if (hostname && !HOSTNAME_RE.test(hostname)) {
    throw new Error('hostname must be a valid domain name');
  }
  if (subdomain && hostname) {
    throw new Error('set either subdomain or hostname for a fixed Cpolar address, not both');
  }
  const remotePort = provider === 'relay' && protocol === 'tcp' ? Number(spec.remotePort ?? 0) : 0;
  if (!Number.isInteger(remotePort) || remotePort < 0 || remotePort > 65535) {
    throw new Error('remotePort must be an integer between 0 and 65535');
  }
  if (!existingNames.includes(name) && existingNames.length >= MAX_TUNNELS) {
    throw new Error(`at most ${MAX_TUNNELS} tunnels are supported`);
  }
  return {
    name, provider, protocol, subdomain, hostname, remotePort, localHost, localPort,
    enabled: spec.enabled !== false,
  };
}

export class TunnelManager {
  constructor(config = {}, options = {}) {
    this.config = normalizeConfig(config);
    this.logger = options.logger ?? (() => {});
    this.onChange = options.onChange ?? (() => {});
    this.onPublicEndpoints = options.onPublicEndpoints ?? (() => {});
    this.canSaveConnection = Boolean(options.canSaveConnection);
    this.stateFile = this.config.stateFile || join(
      process.env.DSH_PROFILE_DIR || join(homedir(), '.dsh'),
      'dsh-tunnel.json',
    );
    this.cpolarInstallDir = this.config.cpolarInstallDir || defaultCpolarInstallDir();
    let savedState = null;
    try {
      const parsed = JSON.parse(readFileSync(this.stateFile, 'utf8'));
      if (parsed && typeof parsed === 'object') savedState = parsed;
    } catch { /* first run or unreadable state file */ }
    this.userCpolarAuthtoken = String(this.config.cpolarUserAuthtoken || savedState?.cpolarUserAuthtoken || '').trim();
    this.server = null;
    this.client = null;
    this.tunnels = this.loadTunnels(savedState?.tunnels ?? null);
    this.persist();
    this.errors = new Map();
    this.publicProviders = new Map();
    this.lastEndpointsSignature = '';
    this.trustDebugProvider = null;
    this.publicLoginUrlProvider = null;
    this.publicLoginExpiryProvider = null;
    this.started = false;
  }

  loadTunnels(savedTunnels = null) {
    const saved = Array.isArray(savedTunnels) ? savedTunnels : null;
    const source = saved ?? this.config.tunnels;
    const out = [];
    const seen = new Set();
    for (const item of source) {
      try {
        const tunnel = validateTunnel(item);
        if (seen.has(tunnel.name)) continue;
        seen.add(tunnel.name);
        out.push(tunnel);
      } catch (error) {
        this.logger(`ignoring invalid tunnel entry: ${error.message}`);
      }
    }
    return out;
  }

  persist() {
    try {
      mkdirSync(dirname(this.stateFile), { recursive: true });
      const tmp = `${this.stateFile}.tmp`;
      const state = { version: 1, tunnels: this.tunnels };
      if (this.userCpolarAuthtoken) state.cpolarUserAuthtoken = this.userCpolarAuthtoken;
      writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
      renameSync(tmp, this.stateFile);
    } catch (error) {
      this.logger(`failed to persist tunnel state: ${error.message}`);
    }
  }

  notify() {
    const status = this.status();
    try {
      // Diagnostics snapshot: never persist launch tokens or login URLs.
      const snapshot = {
        ...status,
        tunnels: status.tunnels.map(tunnel => {
          const { publicLoginUrl, ...rest } = tunnel;
          return { ...rest, publicLoginUrlPresent: Boolean(publicLoginUrl) };
        }),
      };
      writeFileSync(`${this.stateFile}.runtime.json`, JSON.stringify(snapshot, null, 2), 'utf8');
    } catch { /* runtime snapshot is best-effort diagnostics only */ }
    this.onChange(status);
  }

  async start() {
    if (this.started) return this.status();
    this.started = true;
    const cfg = this.config;
    // Eagerly prepare the Cpolar client when a Cpolar tunnel is enabled, so
    // the first public connection does not have to wait for a manual install.
    if (!cfg.cpolarPath && this.tunnels.some(tunnel => tunnel.enabled && tunnel.provider === 'cpolar')) {
      void ensureCpolarBinary({
        installDir: this.cpolarInstallDir,
        logger: this.logger,
      }).catch(error => this.logger(`Cpolar client is not ready: ${error.message}`));
    }
    try {
      if (cfg.role === 'server' || cfg.role === 'both') {
        this.server = new TunnelServer({
          host: cfg.bindHost,
          port: cfg.bindPort,
          publicBindHost: cfg.publicBindHost,
          publicHost: cfg.publicHost,
          publicHttpPort: cfg.publicHttpPort,
          token: cfg.token,
          remotePortStart: cfg.remotePortStart,
          remotePortEnd: cfg.remotePortEnd,
          tlsCert: cfg.tlsCert,
          tlsKey: cfg.tlsKey,
          logger: message => this.logger(message),
        });
        await this.server.listen();
        this.logger(`relay listening on ${cfg.bindHost}:${this.server.boundControlPort}, public HTTP on ${cfg.publicBindHost}:${this.server.boundHttpPort}`);
      }
      if (cfg.role === 'client' || cfg.role === 'both') {
        const serverAddress = cfg.role === 'both'
          ? `127.0.0.1:${this.server.boundControlPort}`
          : cfg.server;
        this.client = new TunnelClient({
          server: serverAddress,
          token: cfg.token,
          tls: cfg.tls,
          tunnels: this.tunnels.filter(t => t.enabled && t.provider === 'relay'),
          logger: message => this.logger(message),
          onPublished: () => this.notify(),
          onState: () => this.notify(),
        });
        if (cfg.autoStart) this.client.start();
      }
    } catch (error) {
      this.started = false;
      this.stop();
      throw error;
    }
    this.syncPublicProviders();
    this.notify();
    return this.status();
  }

  stop() {
    this.started = false;
    this.client?.stop();
    this.client = null;
    this.server?.close();
    this.server = null;
    const entries = [...this.publicProviders.values()];
    this.publicProviders.clear();
    for (const entry of entries) entry.provider.stop();
    this.errors.clear();
    this.emitPublicEndpoints(true);
    this.notify();
  }

  effectiveCpolarAuthtoken() {
    return String(this.userCpolarAuthtoken || this.config.cpolarAuthtoken || '').trim();
  }

  getCpolarTokenInfo() {
    const token = this.effectiveCpolarAuthtoken();
    return {
      configured: Boolean(token),
      source: this.userCpolarAuthtoken ? 'user' : this.config.cpolarAuthtoken ? 'default' : 'none',
      masked: maskSecret(token),
    };
  }

  /**
   * Save (or clear) the user's own Cpolar authtoken. Cleared/empty falls back
   * to the configured default token. Returns only masked metadata.
   */
  setCpolarAuthtoken(token) {
    const next = String(token ?? '').trim();
    if (next && /\s/.test(next)) throw new Error('Cpolar authtoken must not contain whitespace');
    if (next && next.length < 8) throw new Error('Cpolar authtoken is too short');
    if (next === this.userCpolarAuthtoken) return this.getCpolarTokenInfo();
    this.userCpolarAuthtoken = next;
    this.persist();
    let restarted = false;
    for (const [name, entry] of [...this.publicProviders]) {
      if (entry.spec.provider !== 'cpolar') continue;
      this.publicProviders.delete(name);
      entry.provider.stop();
      this.errors.delete(name);
      restarted = true;
    }
    if (restarted) this.syncPublicProviders();
    this.notify();
    return this.getCpolarTokenInfo();
  }

  providerOptions() {
    const cfg = this.config;
    return {
      sshPath: cfg.sshPath,
      sshHost: cfg.sshHost,
      sshUser: cfg.sshUser,
      sshPort: cfg.sshPort,
      sshRemotePort: cfg.sshRemotePort,
      sshUrlPattern: cfg.sshUrlPattern,
      cloudflaredPath: cfg.cloudflaredPath,
      cpolarPath: cfg.cpolarPath,
      cpolarInstallDir: this.cpolarInstallDir,
      logger: this.logger,
      cpolarAuthtoken: this.effectiveCpolarAuthtoken(),
      cpolarRegion: cfg.cpolarRegion,
      reconnectMinMs: cfg.reconnectMinMs,
      reconnectMaxMs: cfg.reconnectMaxMs,
    };
  }

  syncPublicProviders() {
    const wanted = new Map(
      this.started
        ? this.tunnels.filter(t => t.enabled && t.provider !== 'relay').map(t => [t.name, t])
        : [],
    );
    for (const [name, entry] of [...this.publicProviders]) {
      const spec = wanted.get(name);
      const changed = !spec
        || entry.spec.provider !== spec.provider
        || entry.spec.protocol !== spec.protocol
        || entry.spec.localHost !== spec.localHost
        || entry.spec.localPort !== spec.localPort
        || (entry.spec.subdomain ?? '') !== (spec.subdomain ?? '')
        || (entry.spec.hostname ?? '') !== (spec.hostname ?? '');
      if (changed) {
        this.publicProviders.delete(name);
        entry.provider.stop();
        this.errors.delete(name);
      }
    }
    for (const [name, spec] of wanted) {
      if (this.publicProviders.has(name)) continue;
      let provider;
      try {
        provider = createPublicProvider(spec, {
          ...this.providerOptions(),
          onChange: info => this.onProviderChange(name, provider, info),
        });
      } catch (error) {
        this.errors.set(name, error.message);
        this.logger(`cannot start ${spec.provider} tunnel "${name}": ${error.message}`);
        continue;
      }
      this.publicProviders.set(name, { provider, spec: { ...spec } });
      this.logger(`starting ${spec.provider} tunnel "${name}" -> ${spec.localHost}:${spec.localPort}`);
      provider.start();
    }
    this.emitPublicEndpoints();
  }

  onProviderChange(name, provider, info) {
    const entry = this.publicProviders.get(name);
    if (!entry || entry.provider !== provider) return;
    if (info.error) this.errors.set(name, info.error);
    else if (info.state === 'active') this.errors.delete(name);
    this.logger(`public tunnel "${name}" (${info.provider}): ${info.state}${info.url ? ` ${info.url}` : ''}${info.error ? ` (${info.error})` : ''}`);
    this.notify();
    this.emitPublicEndpoints();
  }

  emitPublicEndpoints(force = false) {
    const endpoints = [];
    for (const [name, entry] of this.publicProviders) {
      const state = entry.provider.getState();
      let hostname = '';
      if (state.url) {
        try { hostname = new URL(state.url).hostname; } catch { /* ignore malformed URL */ }
      }
      endpoints.push({
        name,
        provider: entry.spec.provider,
        localHost: entry.spec.localHost,
        localPort: entry.spec.localPort,
        active: state.state === 'active' && Boolean(hostname),
        hostname,
        url: state.url,
      });
    }
    const signature = JSON.stringify(endpoints.map(e => [e.name, e.provider, e.localHost, e.localPort, e.active, e.hostname]));
    if (!force && signature === this.lastEndpointsSignature) return;
    this.lastEndpointsSignature = signature;
    try { this.onPublicEndpoints(endpoints); } catch (error) { this.logger(`public endpoint listener failed: ${error.message}`); }
  }

  syncClient() {
    if (this.client) {
      this.client.setTunnels(this.tunnels.filter(t => t.enabled && t.provider === 'relay'));
    }
    this.syncPublicProviders();
    this.notify();
  }

  /**
   * Keep the DSH Web tunnel pointed at the Host's current Web port. DSH may
   * choose a different localhost port on every start; a stale target makes the
   * public URL open the wrong service and prevents the tokenized login link
   * from being generated.
   */
  syncDshWebPort(port) {
    const nextPort = Number(port);
    if (!Number.isInteger(nextPort) || nextPort < 1 || nextPort > 65535) return;
    const tunnel = this.tunnels.find(t => t.name === 'dsh-web' && t.provider !== 'relay');
    if (!tunnel || tunnel.localPort === nextPort) return;
    tunnel.localPort = nextPort;
    this.persist();
    if (this.started) this.syncPublicProviders();
    this.notify();
  }

  status() {
    const published = this.client?.activeRegistrations ?? new Map();
    const clientState = this.client?.getState();
    const remoteTunnels = this.server?.snapshot().tunnels ?? [];
    const loginUrlFor = (publicUrl, tunnel) => {
      if (!publicUrl || typeof this.publicLoginUrlProvider !== 'function') return null;
      try { return this.publicLoginUrlProvider(publicUrl, tunnel) ?? null; } catch { return null; }
    };
    const loginExpiryFor = publicUrl => {
      if (!publicUrl || typeof this.publicLoginExpiryProvider !== 'function') return null;
      try { return this.publicLoginExpiryProvider(publicUrl) ?? null; } catch { return null; }
    };
    return {
      role: this.config.role,
      autoStart: this.config.autoStart,
      manageTrustedHosts: this.config.manageTrustedHosts,
      cpolarToken: this.getCpolarTokenInfo(),
      cpolarRegion: this.config.cpolarRegion,
      trustDebug: this.trustDebugProvider ? this.trustDebugProvider() : null,
      control: {
        server: this.server
          ? `${this.config.bindHost === '0.0.0.0' ? '127.0.0.1' : this.config.bindHost}:${this.server.boundControlPort}`
          : this.config.server,
        canSaveConnection: this.canSaveConnection,
        state: clientState?.state ?? (this.config.role === 'server' ? 'listening' : this.config.role === 'none' ? 'off' : 'stopped'),
        connected: Boolean(clientState?.connected),
        tokenConfigured: Boolean(this.config.token),
        tls: this.config.tls || Boolean(this.config.tlsCert),
        publicHost: this.config.publicHost,
        publicHttpPort: this.server?.boundHttpPort ?? this.config.publicHttpPort,
        controlPort: this.server?.boundControlPort ?? null,
        sshHost: this.config.sshHost,
      },
      tunnels: this.tunnels.map(tunnel => {
        if (tunnel.provider !== 'relay') {
          const entry = this.publicProviders.get(tunnel.name);
          const info = entry?.provider.getState();
          const rawStatus = info?.state;
          const status = !tunnel.enabled
            ? 'disabled'
            : rawStatus === 'active'
              ? 'active'
              : rawStatus === 'error' || this.errors.has(tunnel.name)
                ? 'error'
                : !this.started ? 'pending' : 'connecting';
          return {
            ...tunnel,
            publicUrl: info?.url ?? null,
            publicLoginUrl: loginUrlFor(info?.url ?? null, tunnel),
            publicLoginUrlExpiresAt: loginExpiryFor(info?.url ?? null),
            status,
            error: this.errors.get(tunnel.name) ?? null,
          };
        }
        const pub = published.get(tunnel.name);
        return {
          ...tunnel,
          publicUrl: pub?.publicUrl ?? null,
          publicLoginUrl: loginUrlFor(pub?.publicUrl ?? null, tunnel),
          publicLoginUrlExpiresAt: loginExpiryFor(pub?.publicUrl ?? null),
          status: !tunnel.enabled
            ? 'disabled'
            : pub
              ? 'active'
              : (clientState && !clientState.connected)
                ? 'connecting'
                : 'pending',
          error: this.errors.get(tunnel.name) ?? null,
        };
      }),
      remoteTunnels,
    };
  }

  list() {
    return this.status().tunnels;
  }

  upsert(spec) {
    const existing = this.tunnels.find(t => t.name === String(spec?.name ?? '').trim());
    const names = this.tunnels.map(t => t.name);
    const normalized = validateTunnel({ ...existing, ...spec }, names);
    if (existing) {
      Object.assign(existing, normalized);
    } else {
      this.tunnels.push(normalized);
    }
    this.errors.delete(normalized.name);
    this.persist();
    this.syncClient();
    return this.status().tunnels.find(t => t.name === normalized.name);
  }

  remove(name) {
    const key = String(name ?? '').trim();
    const index = this.tunnels.findIndex(t => t.name === key);
    if (index < 0) throw new Error(`unknown tunnel "${key}"`);
    const [removed] = this.tunnels.splice(index, 1);
    if (removed.provider === 'relay') {
      this.client?.hub?.send({ t: 'unregister', name: removed.name });
      this.client?.activeRegistrations.delete(removed.name);
    }
    this.errors.delete(removed.name);
    this.persist();
    this.syncClient();
    return { removed: removed.name };
  }

  setEnabled(name, enabled) {
    const tunnel = this.tunnels.find(t => t.name === String(name ?? '').trim());
    if (!tunnel) throw new Error(`unknown tunnel "${name}"`);
    tunnel.enabled = Boolean(enabled);
    this.errors.delete(tunnel.name);
    this.persist();
    this.syncClient();
    return this.status().tunnels.find(t => t.name === tunnel.name);
  }
}
