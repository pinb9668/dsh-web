/**
 * DSH's browser-trust fence (dsh-client-connection) only admits loopback Host
 * headers and authorities listed in its `trustedHosts`. A public tunnel
 * presents a random non-loopback Host, so the Host half registers the active
 * public hostname there and removes it when the tunnel no longer exposes the
 * DSH Web UI.
 *
 * The update mutates the live Connection service's trustedHosts array. Editing
 * the `connection` row through configEditor would restart that plugin and cut
 * every open conversation stream whenever a public URL changed, so runtime
 * registration is deliberate. It is not persisted; this bridge re-applies it
 * when the Connection service or the tunnel URL changes.
 *
 * Only tunnels whose local target is this Host's own Web port are registered;
 * other services need no change to DSH. Authentication is unaffected: the
 * public URL still requires the normal DSH login token/cookie.
 */

function isLoopbackHost(host) {
  const value = String(host ?? '').toLowerCase().replace(/^\[|\]$/g, '');
  return value === 'localhost' || value === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(value);
}

export class TrustedHostsBridge {
  constructor(options) {
    this.connectionProvider = options.connectionProvider;
    this.webPortProvider = options.webPortProvider;
    this.logger = options.logger ?? (() => {});
    this.managed = new Set();
    this.chain = Promise.resolve();
    this.lastEndpoints = [];
    this.lastError = null;
    this.lastErrorStack = null;
    this.updates = 0;
  }

  /** Queue a reconciliation for the currently active public endpoints. */
  reconcile(endpoints) {
    const list = Array.isArray(endpoints) ? endpoints.map(e => ({ ...e })) : [];
    this.lastEndpoints = list;
    this.chain = this.chain
      .then(() => this.apply(list))
      .then(() => {
        this.lastError = null;
        this.lastErrorStack = null;
      })
      .catch(error => {
        this.lastError = error?.message ?? String(error);
        this.lastErrorStack = error?.stack ?? null;
        this.logger(`trusted host update failed: ${this.lastError}`);
      });
    return this.chain;
  }

  getDebug() {
    return {
      managed: [...this.managed],
      endpoints: this.lastEndpoints.map(e => ({ name: e.name, active: e.active, hostname: e.hostname, localPort: e.localPort, localHost: e.localHost })),
      lastError: this.lastError,
      lastErrorStack: this.lastErrorStack,
      updates: this.updates,
    };
  }

  apply(endpoints) {
    const port = Number(this.webPortProvider());
    if (!port) return;
    const connection = this.connectionProvider();
    const trusted = connection?.trustedHosts;
    if (!Array.isArray(trusted)) {
      throw new Error('connection service does not expose a mutable trustedHosts array');
    }
    const desired = [...new Set(
      endpoints
        .filter(item => item.active && Number(item.localPort) === port && isLoopbackHost(item.localHost))
        .map(item => String(item.hostname ?? '').toLowerCase())
        .filter(Boolean),
    )];

    let changed = false;
    const previouslyManaged = new Set(this.managed);
    for (let index = trusted.length - 1; index >= 0; index -= 1) {
      const host = trusted[index];
      if (previouslyManaged.has(host) && !desired.includes(host)) {
        trusted.splice(index, 1);
        changed = true;
      }
    }
    const nextManaged = new Set([...previouslyManaged].filter(host => desired.includes(host)));
    for (const host of desired) {
      if (!trusted.includes(host)) {
        trusted.push(host);
        nextManaged.add(host);
        changed = true;
      }
    }
    this.managed = nextManaged;
    // HostConnectionService snapshots this flag at construction; refresh it so
    // the Client learns that non-loopback authorities are now admitted.
    try {
      connection.allowsRemoteAuthorities = trusted.some(host => !isLoopbackHost(host));
    } catch { /* property may be read-only on a future version */ }
    if (changed) {
      this.updates += 1;
      this.logger(`runtime trusted hosts for DSH Web: [${trusted.join(', ')}]`);
    }
  }
}

export { isLoopbackHost };
