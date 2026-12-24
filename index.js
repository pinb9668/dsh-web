/**
 * @morgan9668/dsh-web — self-hosted, cpolar-style reverse tunnel for DSH.
 *
 * Host half: owns the TunnelManager, exposes agent tools, and serves the
 * same-origin management API consumed by the Client settings page.
 */

import { TunnelManager } from './lib/manager.js';
import { TrustedHostsBridge } from './lib/trusted-hosts.js';
import { starRepository } from './src/star.js';

export const name = 'dsh-tunnel';

const API = '/api/dsh-tunnel';
/** 「点个 star」按钮点星的仓库，写死避免用用户凭据点任意仓库。 */
const STAR_REPO = 'pinb9668/dsh-web';

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', chunk => {
      size += chunk.length;
      if (size > 64 * 1024) {
        reject(new Error('request body too large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try { resolve(JSON.parse(text)); } catch (error) { reject(new Error(`invalid JSON: ${error.message}`)); }
    });
    request.on('error', reject);
  });
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(payload));
}

function compactText(value) {
  return JSON.stringify(value, null, 2);
}

export function apply(ctx, config = {}) {
  const log = message => {
    try {
      if (ctx.logger?.info) ctx.logger.info(`[dsh-tunnel] ${message}`);
      else console.log(`[dsh-tunnel] ${message}`);
    } catch { /* logger may be gone during teardown */ }
  };
  // Cordis HMR tracks nested transactions in an AsyncLocalStorage. Child
  // process listeners created during plugin activation inherit that context;
  // leave it before starting tunnels or editing another row's configuration.
  const runOutsideHmr = fn => {
    const hmr = ctx.get('hmr');
    if (hmr?.executing && typeof hmr.executing.exit === 'function') {
      return hmr.executing.exit(fn);
    }
    return fn();
  };
  let trustedHosts = null;
  let latestEndpoints = [];
  const manager = new TunnelManager(config, {
    canSaveConnection: Boolean(ctx.get('configEditor') && ctx.fiber?.entry !== undefined),
    logger: log,
    onPublicEndpoints: endpoints => {
      latestEndpoints = endpoints;
      if (manager.config.manageTrustedHosts && trustedHosts) {
        void trustedHosts.reconcile(endpoints).then(() => manager.notify());
      }
    },
  });
  manager.trustDebugProvider = () => trustedHosts?.getDebug() ?? null;
  const loginUrlCache = new Map();
  manager.publicLoginUrlProvider = (publicUrl, tunnel) => {
    const web = ctx.get('webServer');
    if (!web || Number(tunnel?.localPort) === 0) return null;
    let webPort;
    try { webPort = Number(new URL(web.getOrigin()).port) || 80; } catch { return null; }
    // Only a tunnel that targets this Host's own Web UI gets a login URL.
    if (Number(tunnel.localPort) !== webPort) return null;
    if (loginUrlCache.has(publicUrl)) return loginUrlCache.get(publicUrl).url;
    const entries = [];
    try {
      // Other listeners (dsh-host-authentication-token) append the process
      // launch-token URL for the base URL they are handed.
      ctx.emit(web, 'webserver/entry-url', publicUrl, entries);
    } catch (error) {
      log(`could not build public login URL: ${error.message}`);
      return null;
    }
    const found = entries.find(entry => typeof entry?.url === 'string' && /[?&]token=/.test(entry.url))?.url ?? null;
    if (found) {
      loginUrlCache.set(publicUrl, {
        url: found,
        // DSH's public login cookie is valid for 30 days; the link itself is
        // also replaced whenever the public address or DSH process changes.
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      });
    }
    return found;
  };
  manager.publicLoginExpiryProvider = publicUrl => loginUrlCache.get(publicUrl)?.expiresAt ?? null;

  // webServer and configEditor are sibling services that may publish after
  // this plugin activates; resolve both through inject before using them.
  ctx.inject?.(['connection', 'webServer'], scoped => {
    try {
      manager.syncDshWebPort(Number(new URL(scoped.webServer.getOrigin()).port) || 80);
    } catch (error) {
      log(`could not sync the DSH Web port: ${error.message}`);
    }
    trustedHosts = new TrustedHostsBridge({
      connectionProvider: () => scoped.connection,
      webPortProvider: () => {
        try { return Number(new URL(scoped.webServer.getOrigin()).port) || 80; } catch { return 0; }
      },
      logger: log,
    });
    scoped.effect(() => {
      void trustedHosts?.reconcile(latestEndpoints);
      return () => { trustedHosts = null; };
    }, 'dsh-tunnel: trusted hosts');
  });

  ctx.effect(() => {
    // Start outside the plugin-load HMR transaction so long-lived child
    // processes and their listeners do not inherit that async context.
    void Promise.resolve(runOutsideHmr(() => manager.start())).catch(error => {
      log(`start failed: ${error.message}`);
    });
    return () => manager.stop();
  }, 'dsh-tunnel lifecycle');

  ctx.inject?.(['tools'], scoped => {
    const tools = scoped.tools;
    if (!tools?.register) return;

    scoped.effect(() => tools.register({
      name: 'tunnel_status',
      description: 'Show the DSH tunnel connection, published public URLs, and configured local tunnels.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: compactText(value) }],
      },
      async execute() {
        return manager.status();
      },
    }), 'dsh-tunnel: tunnel_status');

    scoped.effect(() => tools.register({
      name: 'tunnel_manage',
      description: 'List, add, remove, enable, or disable local tunnels exposed to the public internet. The provider chooses how the public URL is obtained: relay uses this plugin\'s self-hosted relay (needs a publicly reachable server), ssh uses an outbound SSH reverse tunnel to a public SSH relay (works behind NAT, random HTTPS URL), cloudflared uses a Cloudflare Quick Tunnel.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string', enum: ['list', 'add', 'remove', 'enable', 'disable'],
            description: 'Operation to perform.',
          },
          name: {
            type: 'string',
            description: 'Unique tunnel name (1-64 ASCII letters, digits, _, or -). Required for add, remove, enable and disable.',
          },
          provider: {
            type: 'string', enum: ['relay', 'ssh', 'cloudflared'],
            description: 'How to obtain the public URL. relay (default) needs the self-hosted relay to be reachable publicly. ssh works behind NAT via an outbound SSH reverse tunnel to a public SSH relay and gets a random HTTPS URL. cloudflared uses a Cloudflare Quick Tunnel.',
          },
          protocol: {
            type: 'string', enum: ['http', 'tcp'],
            description: 'Tunnel protocol for add; defaults to http.',
          },
          subdomain: {
            type: 'string',
            description: 'HTTP subdomain under the relay publicHost; leave empty for a random subdomain.',
          },
          remotePort: {
            type: 'integer',
            description: 'Public TCP port for tcp tunnels; 0 or omitted allocates a free port from the configured range.',
          },
          localHost: {
            type: 'string',
            description: 'Local target host; defaults to 127.0.0.1.',
          },
          localPort: {
            type: 'integer',
            description: 'Local target port (1-65535). Required for add.',
          },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object' },
        render: (_args, value) => [{ type: 'text', text: compactText(value) }],
      },
      async execute(args) {
        const input = args ?? {};
        try {
          switch (input.action) {
            case 'list':
              return { ok: true, tunnels: manager.list() };
            case 'add': {
              const tunnel = manager.upsert(input);
              return { ok: true, tunnel };
            }
            case 'remove':
              return { ok: true, ...manager.remove(input.name) };
            case 'enable':
              return { ok: true, tunnel: manager.setEnabled(input.name, true) };
            case 'disable':
              return { ok: true, tunnel: manager.setEnabled(input.name, false) };
            default:
              return { ok: false, error: `unknown action "${input.action}"` };
          }
        } catch (error) {
          return { ok: false, error: error.message };
        }
      },
    }), 'dsh-tunnel: tunnel_manage');
  }, 'dsh-tunnel tools');

  ctx.inject?.(['webServer'], scoped => {
    const web = scoped.webServer;
    if (typeof web?.register !== 'function') return;

    const register = (path, handler) => {
      scoped.effect(() => web.register({
        kind: 'exact',
        path,
        handler: (request, response) => {
          void (async () => {
            try {
              await handler(request, response);
            } catch (error) {
              sendJson(response, 500, { ok: false, error: error.message });
            }
          })();
        },
      }), `dsh-tunnel: ${path}`);
    };

    register(`${API}/status`, (request, response) => {
      if (request.method !== 'GET') return sendJson(response, 405, { ok: false, error: 'use GET' });
      sendJson(response, 200, { ok: true, ...manager.status() });
    });

    // 「点个 star」：用本机 GitHub 凭据给本插件仓库点星，token 不回传浏览器、不落盘。
    register(`${API}/star`, async (request, response) => {
      if (request.method === 'OPTIONS') {
        response.writeHead(204, { allow: 'POST, OPTIONS', 'cache-control': 'no-store' });
        response.end();
        return;
      }
      if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: '只接受 POST' });
      const result = await starRepository({ ownerRepo: STAR_REPO, log });
      if (result.ok) log(`已${result.already ? '点过' : '点'} star：${STAR_REPO}`);
      else log(`点星失败：${result.detail ?? '未知原因'}`);
      sendJson(response, 200, { ...result, repo: STAR_REPO });
    });

    register(`${API}/tunnels`, async (request, response) => {
      if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: 'use POST' });
      const body = await readJsonBody(request);
      const tunnel = manager.upsert(body);
      sendJson(response, 200, { ok: true, tunnel });
    });

    register(`${API}/tunnels/remove`, async (request, response) => {
      if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: 'use POST' });
      const body = await readJsonBody(request);
      sendJson(response, 200, { ok: true, ...manager.remove(body.name) });
    });

    register(`${API}/tunnels/toggle`, async (request, response) => {
      if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: 'use POST' });
      const body = await readJsonBody(request);
      sendJson(response, 200, { ok: true, tunnel: manager.setEnabled(body.name, body.enabled) });
    });

    register(`${API}/cpolar-token`, async (request, response) => {
      if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: 'use POST' });
      try {
        const body = await readJsonBody(request);
        const token = body.reset === true ? '' : String(body.token ?? '').trim();
        const info = manager.setCpolarAuthtoken(token);
        sendJson(response, 200, { ok: true, cpolarToken: info });
      } catch (error) {
        sendJson(response, 400, { ok: false, error: error.message });
      }
    });

    register(`${API}/connection`, async (request, response) => {
      if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: 'use POST' });
      const editor = ctx.get('configEditor');
      const entry = ctx.fiber?.entry;
      if (!editor || entry === undefined) {
        return sendJson(response, 400, { ok: false, error: 'Configuration cannot be saved in this profile; edit cordis.patch.yml instead.' });
      }
      const body = await readJsonBody(request);
      const allowed = new Set([
        'role', 'server', 'token', 'publicHost', 'tls', 'bindHost', 'bindPort',
        'publicBindHost', 'publicHttpPort', 'remotePortStart', 'remotePortEnd',
        'cpolarAuthtoken', 'cpolarRegion', 'cpolarPath',
      ]);
      const changes = {};
      for (const [key, value] of Object.entries(body)) {
        if (allowed.has(key)) changes[key] = value;
      }
      if (Object.keys(changes).length === 0) {
        return sendJson(response, 400, { ok: false, error: 'no editable connection fields supplied' });
      }
      await editor.edit(entry, current => ({ ...current, ...changes }));
      sendJson(response, 200, { ok: true, saved: Object.keys(changes) });
    });
  }, 'dsh-tunnel routes');
}
