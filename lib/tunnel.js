/**
 * DSH Tunnel — a self-hosted, cpolar-style reverse tunnel.
 *
 * A relay server accepts authenticated control connections from tunnel clients
 * and exposes public HTTP (virtual-host) and TCP endpoints. Every public
 * connection is multiplexed over the client's persistent control socket and
 * piped transparently to a local service. Only Node.js built-ins are used.
 */

import net from 'node:net';
import tls from 'node:tls';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  FrameCodec,
  INITIAL_WINDOW,
  PROTOCOL_VERSION,
  WINDOW_STEP,
  createHttpHostSniffer,
  encodeFrame,
  randomSubdomain,
  sendFrame,
} from './protocol.js';

const DEBUG = Boolean(process.env.DSH_TUNNEL_DEBUG);
function dbg(...args) {
  if (DEBUG) console.error('[tunnel]', ...args);
}

function digest(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest();
}

function tokenMatches(expected, actual) {
  const a = digest(expected);
  const b = digest(actual);
  return timingSafeEqual(a, b);
}

function nextStreamId(state) {
  state.streamSeq += 1;
  return state.streamSeq;
}

function closeQuietly(socket) {
  try { socket?.destroy(); } catch { /* already closed */ }
}

/**
 * Per-connection stream multiplexer with a byte-window so a fast public peer
 * cannot exhaust the memory of a slow local service (or vice versa).
 */
class StreamHub {
  constructor(control, onFrame, label = 'hub') {
    this.control = control;
    this.onFrame = onFrame;
    this.label = label;
    this.streams = new Map();
    this.streamSeq = 0;
    this.closed = false;

    this.codec = new FrameCodec((header, data) => this.handleFrame(header, data));
    dbg(this.label, 'created');
    control.on('data', chunk => {
      dbg(this.label, 'recv bytes', chunk.length);
      try {
        this.codec.push(chunk);
      } catch (error) {
        this.onFrame({ t: 'error', code: 'protocol', message: error.message }, Buffer.alloc(0));
        closeQuietly(control);
      }
    });
    control.on('close', () => this.destroy());
    control.on('error', () => this.destroy());
  }

  send(header, data) {
    if (this.closed) return false;
    if (header.t === 'window' || header.t === 'end' || header.t === 'open') dbg(this.label, 'send', header.t, header.streamId, header.delta ?? '');
    const ok = sendFrame(this.control, header, data);
    if (header.t === 'window' && !ok) dbg(this.label, 'send window FAILED', header.streamId, header.delta);
    return ok;
  }

  openStream(socket, header = {}, options = {}) {
    const id = nextStreamId(this);
    const stream = {
      id,
      socket,
      queue: [],
      inbox: [],
      window: INITIAL_WINDOW,
      ackPending: 0,
      endedLocal: false,
      endedRemote: false,
      pendingEnd: false,
      endSent: false,
    };
    this.streams.set(id, stream);
    if (options.bind !== false) this.bindSocket(stream);
    if (!this.send({ t: 'open', streamId: id, ...header })) {
      this.removeStream(id);
      closeQuietly(socket);
      return null;
    }
    return stream;
  }

  /** Queue bytes from a raw socket whose lifecycle is managed by the caller. */
  sendFromLocal(stream, chunk) {
    if (stream.endedLocal || this.closed) return;
    stream.queue.push(chunk);
    this.pump(stream);
  }

  /** Attach a locally dialed socket to an already-opened remote stream. */
  attachStream(id, socket) {
    const stream = this.streams.get(id);
    if (!stream) {
      closeQuietly(socket);
      return null;
    }
    if (stream.socket) {
      closeQuietly(socket);
      return null;
    }
    stream.socket = socket;
    this.bindSocket(stream);
    for (const chunk of stream.inbox.splice(0)) {
      if (!this.writeTarget(stream, chunk)) break;
    }
    if (stream.endedRemote && !socket.writableEnded) socket.end();
    return stream;
  }

  /** Reserve a stream id before its local target socket is available. */
  reserveStream(id) {
    if (this.streams.has(id)) return this.streams.get(id);
    const stream = {
      id,
      socket: null,
      queue: [],
      inbox: [],
      window: INITIAL_WINDOW,
      ackPending: 0,
      endedLocal: false,
      endedRemote: false,
      pendingEnd: false,
      endSent: false,
    };
    this.streams.set(id, stream);
    return stream;
  }

  bindSocket(stream) {
    const socket = stream.socket;
    if (!socket) return;
    socket.on('data', chunk => {
      if (stream.endedLocal || this.closed) return;
      stream.queue.push(chunk);
      this.pump(stream);
    });
    socket.on('end', () => {
      this.sendEnd(stream.id);
    });
    socket.on('close', () => {
      this.sendEnd(stream.id);
    });
    socket.on('error', () => {
      this.endStream(stream.id, 'local_error');
    });
  }

  pump(stream) {
    while (stream.queue.length > 0 && stream.window > 0 && !this.closed) {
      const chunk = stream.queue[0];
      const allowed = Math.min(chunk.length, Math.max(stream.window, 1));
      const part = allowed === chunk.length ? chunk : chunk.subarray(0, allowed);
      stream.window -= part.length;
      const ok = this.send({ t: 'data', streamId: stream.id }, part);
      dbg(this.label, 'pump data', stream.id, part.length, 'windowLeft', stream.window);
      if (!ok) {
        this.removeStream(stream.id);
        return;
      }
      if (allowed === chunk.length) stream.queue.shift();
      else stream.queue[0] = chunk.subarray(allowed);
    }
    if (stream.queue.length > 0 && stream.window <= 0) stream.socket?.pause();
    else stream.socket?.resume();
    this.flushPendingEnd(stream);
  }

  writeTarget(stream, data) {
    const socket = stream.socket;
    if (!socket || socket.destroyed || socket.writableEnded) return false;
    const ok = socket.write(data);
    dbg(this.label, 'writeTarget', stream.id, data.length, 'ok', ok, 'pending', stream.ackPending);
    if (ok) {
      stream.ackPending += data.length;
      this.maybeAck(stream);
    } else {
      socket.once('drain', () => {
        dbg(this.label, 'drain', stream.id, data.length);
        stream.ackPending += data.length;
        this.maybeAck(stream);
      });
    }
    return true;
  }

  /**
   * Signal that the local side has no more bytes to send, keeping it writable.
   * The end frame is deferred until every queued byte has been sent, so flow
   * control can never truncate the tail of a response or request.
   */
  sendEnd(id) {
    const stream = this.streams.get(id);
    if (!stream || stream.pendingEnd || stream.endSent) return;
    stream.endedLocal = true;
    stream.pendingEnd = true;
    this.flushPendingEnd(stream);
  }

  flushPendingEnd(stream) {
    if (!stream.pendingEnd || stream.endSent || stream.queue.length > 0 || this.closed) return;
    stream.endSent = true;
    this.flushAck(stream);
    this.send({ t: 'end', streamId: stream.id });
    if (stream.endedRemote) this.removeStream(stream.id);
  }

  maybeAck(stream) {
    if (stream.ackPending >= WINDOW_STEP) this.flushAck(stream);
  }

  flushAck(stream) {
    const delta = stream.ackPending;
    if (delta <= 0) return;
    stream.ackPending = 0;
    this.send({ t: 'window', streamId: stream.id, delta });
  }

  endStream(id, reason = '') {
    const stream = this.streams.get(id);
    if (!stream) return;
    stream.endSent = true;
    this.send({ t: 'end', streamId: id, reason });
    if (stream.socket && !stream.socket.destroyed) stream.socket.end();
    this.removeStream(id);
  }

  removeStream(id) {
    const stream = this.streams.get(id);
    if (!stream) return;
    this.streams.delete(id);
    stream.queue.length = 0;
    stream.inbox.length = 0;
  }

  handleFrame(header, data) {
    dbg(this.label, 'frame', header.t, header.streamId ?? '', data.length);
    if (header.t === 'data') {
      const stream = this.streams.get(header.streamId);
      if (!stream) return;
      if (!stream.socket) stream.inbox.push(data);
      else if (!this.writeTarget(stream, data)) dbg(this.label, 'writeTarget FAILED', stream.id, data.length);
      return;
    }
    if (header.t === 'window') {
      const stream = this.streams.get(header.streamId);
      if (!stream) return;
      stream.window += Number(header.delta) || 0;
      dbg(this.label, 'recv window', stream.id, header.delta, 'now', stream.window);
      this.pump(stream);
      return;
    }
    if (header.t === 'end') {
      const stream = this.streams.get(header.streamId);
      if (!stream) return;
      stream.endedRemote = true;
      this.flushAck(stream);
      if (stream.socket && !stream.socket.destroyed) stream.socket.end();
      if (stream.endSent) this.removeStream(stream.id);
      return;
    }
    if (header.t === 'error' && header.streamId !== undefined) {
      this.endStream(header.streamId, header.message);
      return;
    }
    this.onFrame(header, data);
  }

  destroy() {
    if (this.closed) return;
    this.closed = true;
    for (const id of [...this.streams.keys()]) {
      const stream = this.streams.get(id);
      if (stream?.socket && !stream.socket.destroyed) stream.socket.destroy();
      this.streams.delete(id);
    }
  }
}

/**
 * Public-facing relay server.
 *
 * Listens on a control port (clients), an HTTP port (virtual-host routing by
 * `Host`), and one TCP port per registered TCP tunnel.
 */
export class TunnelServer {
  constructor(options = {}) {
    this.options = {
      host: options.host ?? '0.0.0.0',
      port: options.port ?? 7000,
      publicBindHost: options.publicBindHost ?? options.host ?? '0.0.0.0',
      publicHost: options.publicHost ?? 'localhost',
      publicHttpPort: options.publicHttpPort ?? 8080,
      token: options.token ?? '',
      remotePortStart: options.remotePortStart ?? 20000,
      remotePortEnd: options.remotePortEnd ?? 20100,
      tlsCert: options.tlsCert ?? '',
      tlsKey: options.tlsKey ?? '',
      logger: options.logger ?? (() => {}),
    };
    this.connections = new Set();
    this.httpTunnels = new Map(); // hostname -> { conn, name }
    this.tcpTunnels = new Map();  // remotePort -> { conn, name, server }
    this.controlServer = null;
    this.httpServer = null;
    this.started = false;
    this.boundControlPort = null;
    this.boundHttpPort = null;
  }

  listen() {
    if (this.started) return Promise.resolve(this.addresses());
    const opts = this.options;
    const tlsOptions = opts.tlsCert && opts.tlsKey
      ? { cert: opts.tlsCert, key: opts.tlsKey }
      : null;

    const onControl = socket => this.acceptControl(socket);
    this.controlServer = tlsOptions
      ? tls.createServer(tlsOptions, onControl)
      : net.createServer(onControl);
    this.controlServer.on('error', error => this.options.logger(`control server error: ${error.message}`));

    this.httpServer = net.createServer({ allowHalfOpen: true }, socket => this.acceptHttp(socket));
    this.httpServer.on('error', error => this.options.logger(`public HTTP server error: ${error.message}`));

    return new Promise((resolve, reject) => {
      const failures = [];
      const done = () => {
        if (failures.length > 0) {
          this.close();
          reject(failures[0]);
        } else {
          this.started = true;
          resolve(this.addresses());
        }
      };
      let pending = 2;
      const settle = error => {
        if (error) failures.push(error);
        pending -= 1;
        if (pending === 0) done();
      };
      this.controlServer.listen(opts.port, opts.host, () => {
        this.boundControlPort = this.controlServer.address().port;
        settle(null);
      });
      this.controlServer.once('error', settle);
      this.httpServer.listen(opts.publicHttpPort, opts.publicBindHost, () => {
        this.boundHttpPort = this.httpServer.address().port;
        settle(null);
      });
      this.httpServer.once('error', settle);
    });
  }

  addresses() {
    return {
      controlPort: this.boundControlPort,
      httpPort: this.boundHttpPort,
      publicHost: this.options.publicHost,
      tokenConfigured: Boolean(this.options.token),
    };
  }

  close() {
    this.started = false;
    this.boundControlPort = null;
    this.boundHttpPort = null;
    for (const conn of [...this.connections]) closeQuietly(conn.socket);
    this.connections.clear();
    this.httpTunnels.clear();
    for (const entry of this.tcpTunnels.values()) {
      try { entry.server?.close(); } catch { /* ignore */ }
    }
    this.tcpTunnels.clear();
    for (const server of [this.controlServer, this.httpServer]) {
      try { server?.close(); } catch { /* ignore */ }
    }
    this.controlServer = null;
    this.httpServer = null;
  }

  acceptControl(socket) {
    socket.setNoDelay(true);
    const conn = {
      socket,
      authenticated: false,
      tunnels: new Map(), // name -> registration
      hub: null,
    };
    this.connections.add(conn);
    conn.hub = new StreamHub(socket, (h, d) => this.handleControl(conn, h, d), 'server-ctrl');
    // If a client connects and sends nothing for 15 seconds, drop it.
    const timeout = setTimeout(() => {
      if (!conn.authenticated) closeQuietly(socket);
    }, 15_000);
    socket.once('close', () => {
      clearTimeout(timeout);
      this.dropConnection(conn);
    });
    socket.once('error', () => this.dropConnection(conn));
  }

  handleControl(conn, header, data) {
    void data;
    if (header.t === 'hello') {
      if (conn.authenticated) return;
      const expected = this.options.token;
      if (expected && !tokenMatches(expected, header.token)) {
        this.sendControl(conn, { t: 'error', code: 'auth', message: 'invalid tunnel token' });
        closeQuietly(conn.socket);
        return;
      }
      if (header.version !== PROTOCOL_VERSION) {
        this.sendControl(conn, { t: 'error', code: 'version', message: `expected protocol v${PROTOCOL_VERSION}` });
        closeQuietly(conn.socket);
        return;
      }
      conn.authenticated = true;
      this.sendControl(conn, {
        t: 'welcome',
        version: PROTOCOL_VERSION,
        publicHost: this.options.publicHost,
        publicHttpPort: this.boundHttpPort ?? this.options.publicHttpPort,
      });
      return;
    }
    if (!conn.authenticated) {
      this.sendControl(conn, { t: 'error', code: 'auth_required', message: 'authenticate first' });
      closeQuietly(conn.socket);
      return;
    }
    if (header.t === 'ping') {
      this.sendControl(conn, { t: 'pong', id: header.id });
      return;
    }
    if (header.t === 'register') {
      void this.handleRegister(conn, header);
      return;
    }
    if (header.t === 'unregister') {
      this.unregister(conn, header.name);
      return;
    }
    if (header.t === 'window' || header.t === 'data' || header.t === 'end') {
      conn.hub?.handleFrame(header, data);
    }
  }

  sendControl(conn, header, data) {
    return conn.hub?.send(header, data) ?? false;
  }

  async handleRegister(conn, header) {
    const name = String(header.name ?? '').trim();
    const protocol = header.protocol === 'tcp' ? 'tcp' : 'http';
    if (!name || name.length > 64) {
      this.sendControl(conn, { t: 'error', requestId: header.requestId, code: 'invalid_name', message: 'invalid tunnel name' });
      return;
    }
    if (header.remotePort !== undefined && header.remotePort !== null) {
      const port = Number(header.remotePort);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        this.sendControl(conn, { t: 'error', requestId: header.requestId, code: 'invalid_port', message: 'invalid remotePort' });
        return;
      }
    }
    const existing = conn.tunnels.get(name);
    if (existing) this.unregister(conn, name);

    if (protocol === 'http') {
      const subdomain = sanitizeSubdomain(header.subdomain) || randomSubdomain();
      const hostname = subdomain === this.options.publicHost.toLowerCase()
        ? subdomain
        : `${subdomain}.${this.options.publicHost.toLowerCase()}`;
      if (this.httpTunnels.has(hostname)) {
        this.sendControl(conn, {
          t: 'error', requestId: header.requestId, code: 'subdomain_taken',
          message: `public hostname ${hostname} is already in use`,
        });
        return;
      }
      const reg = {
        name, protocol, hostname, subdomain,
        localHost: String(header.localHost || '127.0.0.1'),
        localPort: Number(header.localPort),
        conn,
      };
      this.httpTunnels.set(hostname, reg);
      conn.tunnels.set(name, reg);
      this.sendControl(conn, {
        t: 'registered', requestId: header.requestId, name, protocol,
        hostname, subdomain,
        publicUrl: `http://${hostname}${this.publicHttpPort() === 80 ? '' : `:${this.publicHttpPort()}`}`,
      });
      return;
    }

    // TCP tunnel: bind a public port.
    const requested = Number(header.remotePort) || 0;
    let chosenPort = requested;
    let server = null;
    try {
      ({ port: chosenPort, server } = await this.bindTcpPort(requested, conn, name));
    } catch (error) {
      this.sendControl(conn, {
        t: 'error', requestId: header.requestId, code: 'port_unavailable', message: error.message,
      });
      return;
    }
    const reg = {
      name, protocol: 'tcp', remotePort: chosenPort,
      localHost: String(header.localHost || '127.0.0.1'),
      localPort: Number(header.localPort),
      conn, server,
    };
    this.tcpTunnels.set(chosenPort, reg);
    conn.tunnels.set(name, reg);
    this.sendControl(conn, {
      t: 'registered', requestId: header.requestId, name, protocol: 'tcp',
      remotePort: chosenPort,
      publicUrl: `tcp://${this.options.publicHost}:${chosenPort}`,
    });
  }

  publicHttpPort() {
    return this.boundHttpPort ?? this.options.publicHttpPort;
  }

  async bindTcpPort(requested, conn, name) {
    const opts = this.options;
    const candidates = requested > 0
      ? [requested]
      : Array.from({ length: opts.remotePortEnd - opts.remotePortStart + 1 }, (_, i) => opts.remotePortStart + i);
    let lastError = null;
    for (const port of candidates) {
      if (this.tcpTunnels.has(port)) {
        lastError = new Error(`public port ${port} is already in use`);
        continue;
      }
      const result = await new Promise(resolve => {
        const server = net.createServer({ allowHalfOpen: true }, socket => {
          const reg = this.tcpTunnels.get(port);
          if (!reg || reg.conn !== conn || !conn.hub) {
            closeQuietly(socket);
            return;
          }
          socket.setNoDelay(true);
          conn.hub.openStream(socket, { name, protocol: 'tcp' });
        });
        const cleanup = () => { server.removeListener('error', onError); };
        const onError = error => {
          cleanup();
          resolve({ error });
        };
        server.once('error', onError);
        server.listen(port, opts.publicBindHost, () => {
          cleanup();
          resolve({ port, server });
        });
      });
      if (result.error) {
        lastError = result.error;
        continue;
      }
      return result;
    }
    throw lastError ?? new Error('no public TCP port available');
  }

  unregister(conn, name) {
    const reg = conn.tunnels.get(name);
    if (!reg) return;
    conn.tunnels.delete(name);
    if (reg.protocol === 'http') {
      if (this.httpTunnels.get(reg.hostname) === reg) this.httpTunnels.delete(reg.hostname);
    } else if (this.tcpTunnels.get(reg.remotePort) === reg) {
      this.tcpTunnels.delete(reg.remotePort);
      try { reg.server?.close(); } catch { /* ignore */ }
    }
  }

  dropConnection(conn) {
    for (const name of [...conn.tunnels.keys()]) this.unregister(conn, name);
    conn.hub?.destroy();
    this.connections.delete(conn);
  }

  acceptHttp(socket) {
    socket.setNoDelay(true);
    const sniffer = createHttpHostSniffer((host, peeked) => {
      const reg = this.resolveHttp(host);
      if (!reg || !reg.conn.hub) {
        socket.end(
          'HTTP/1.1 404 Not Found\r\n' +
          'Content-Type: text/plain; charset=utf-8\r\n' +
          'Connection: close\r\n\r\n' +
          `No DSH tunnel published for "${host}".\n`,
        );
        return;
      }
      const stream = reg.conn.hub.openStream(
        socket, { name: reg.name, protocol: 'http', host }, { bind: false },
      );
      if (!stream) return;
      const hub = reg.conn.hub;
      // Replay the peeked HTTP request bytes, then forward every later chunk.
      hub.sendFromLocal(stream, forceConnectionClose(peeked));
      socket.on('data', chunk => hub.sendFromLocal(stream, chunk));
      // HTTP/1.1 half-closes the request direction before the response arrives:
      // announce the end of the request without closing the public socket.
      socket.once('end', () => hub.sendEnd(stream.id));
      socket.once('close', () => {
        dbg('public-http', 'close', stream.id);
        hub.sendEnd(stream.id);
        hub.removeStream(stream.id);
      });
    });
    socket.on('data', chunk => {
      sniffer(chunk);
    });
    socket.on('error', error => {
      dbg('public-http', 'error', error.message);
      closeQuietly(socket);
    });
  }

  resolveHttp(host) {
    if (!host) return undefined;
    const lower = host.toLowerCase();
    const direct = this.httpTunnels.get(lower);
    if (direct) return direct;
    const suffix = `.${this.options.publicHost.toLowerCase()}`;
    if (lower.endsWith(suffix)) {
      return this.httpTunnels.get(lower.slice(0, -suffix.length));
    }
    return undefined;
  }

  /** Snapshot of live registrations for the management API. */
  snapshot() {
    return {
      role: 'server',
      publicHost: this.options.publicHost,
      publicHttpPort: this.options.publicHttpPort,
      controlPort: this.options.controlPort ?? this.options.port,
      activeClients: this.connections.size,
      tunnels: [
        ...[...this.httpTunnels.values()].map(reg => ({
          name: reg.name, protocol: 'http', publicUrl: `http://${reg.hostname}${this.publicHttpPort() === 80 ? '' : `:${this.publicHttpPort()}`}`,
        })),
        ...[...this.tcpTunnels.values()].map(reg => ({
          name: reg.name, protocol: 'tcp', publicUrl: `tcp://${this.options.publicHost}:${reg.remotePort}`,
        })),
      ],
    };
  }
}

function sanitizeSubdomain(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return '';
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(text)) {
    throw new Error('subdomain may contain only lowercase letters, digits and hyphens');
  }
  return text;
}

/**
 * HTTP/1.1 keep-alive would reuse one public socket for several requests with
 * different Host headers, which cannot be multiplexed onto one tunnel stream.
 * Ask the local server to close each connection after its response instead.
 * Upgrade requests (WebSocket) keep their original Connection header.
 */
function forceConnectionClose(peeked) {
  const end = peeked.indexOf('\r\n\r\n', 0, 'ascii');
  if (end < 0) return peeked;
  const head = peeked.toString('latin1', 0, end);
  if (/^Connection:[ \t]*upgrade/im.test(head)) return peeked;
  let nextHead;
  if (/^Connection:[^\r\n]*\r?$/im.test(head)) {
    nextHead = head.replace(/^Connection:[^\r\n]*(\r?)$/im, (_, cr) => `Connection: close${cr}`);
  } else {
    nextHead = `${head}\r\nConnection: close`;
  }
  return Buffer.concat([Buffer.from(nextHead, 'latin1'), peeked.subarray(end)]);
}

/**
 * Tunnel client: keeps a persistent control connection, registers local
 * services, multiplexes public streams to local TCP sockets, and reconnects.
 */
export class TunnelClient {
  constructor(options = {}) {
    this.options = {
      server: options.server ?? '127.0.0.1:7000',
      token: options.token ?? '',
      tls: options.tls ?? false,
      rejectUnauthorized: options.rejectUnauthorized ?? true,
      tunnels: Array.isArray(options.tunnels) ? options.tunnels : [],
      reconnectMinMs: options.reconnectMinMs ?? 1000,
      reconnectMaxMs: options.reconnectMaxMs ?? 30000,
      pingIntervalMs: options.pingIntervalMs ?? 15_000,
      logger: options.logger ?? (() => {}),
      onPublished: options.onPublished ?? (() => {}),
      onState: options.onState ?? (() => {}),
    };
    this.socket = null;
    this.hub = null;
    this.state = 'stopped';
    this.connected = false;
    this.activeRegistrations = new Map(); // name -> published info
    this.pending = new Map(); // requestId -> resolve/reject
    this.requestSeq = 0;
    this.specs = new Map(this.options.tunnels.map(t => [t.name, t]));
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.reconnectDelay = this.options.reconnectMinMs;
    this.stopped = true;
  }

  getState() {
    return {
      state: this.state,
      connected: this.connected,
      server: this.options.server,
      registrations: Object.fromEntries(this.activeRegistrations),
    };
  }

  start() {
    this.stopped = false;
    this.setState('connecting');
    this.connect();
  }

  stop() {
    this.stopped = true;
    this.setState('stopped');
    clearTimeout(this.reconnectTimer);
    clearInterval(this.pingTimer);
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.activeRegistrations.clear();
    for (const entry of this.pending.values()) entry.reject(new Error('tunnel client stopped'));
    this.pending.clear();
    closeQuietly(this.socket);
    this.socket = null;
    this.hub = null;
    this.connected = false;
  }

  setState(state) {
    this.state = state;
    this.options.onState(this.getState());
  }

  /** Update tunnel specs and synchronize registrations on an open connection. */
  setTunnels(tunnels) {
    this.options.tunnels = Array.isArray(tunnels) ? tunnels : [];
    const wanted = new Map(this.options.tunnels.map(t => [t.name, t]));
    for (const name of [...this.activeRegistrations.keys()]) {
      if (!wanted.has(name) || wanted.get(name).enabled === false) {
        this.hub?.send({ t: 'unregister', name });
        this.activeRegistrations.delete(name);
      }
    }
    for (const [name, spec] of wanted) {
      const prev = this.specs.get(name);
      const changed = !prev
        || prev.localPort !== spec.localPort
        || prev.localHost !== spec.localHost
        || prev.protocol !== spec.protocol
        || prev.subdomain !== spec.subdomain
        || prev.remotePort !== spec.remotePort;
      if (changed && this.activeRegistrations.has(name)) {
        this.hub?.send({ t: 'unregister', name });
        this.activeRegistrations.delete(name);
      }
      this.specs.set(name, spec);
      if (this.connected && spec.enabled !== false && !this.activeRegistrations.has(name)) {
        void this.register(spec);
      }
    }
    for (const name of [...this.specs.keys()]) {
      if (!wanted.has(name)) this.specs.delete(name);
    }
    this.options.onPublished(this.getState().registrations);
  }

  connect() {
    if (this.stopped) return;
    const raw = this.options.server;
    const target = raw.includes('://') ? new URL(raw) : new URL(`tcp://${raw}`);
    const host = target.hostname || '127.0.0.1';
    const port = Number(target.port) || (this.options.tls ? 443 : 7000);
    const useTls = this.options.tls || target.protocol === 'tls:' || target.protocol === 'ssl:';

    this.setState('connecting');
    const socket = useTls
      ? tls.connect({ host, port, rejectUnauthorized: this.options.rejectUnauthorized })
      : net.connect({ host, port });
    this.socket = socket;
    socket.setNoDelay(true);

    const onError = error => {
      if (this.socket === socket) this.options.logger(`tunnel connection error: ${error.message}`);
    };
    socket.on('error', onError);
    socket.once('close', () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.hub = null;
      this.connected = false;
      this.activeRegistrations.clear();
      for (const entry of this.pending.values()) entry.reject(new Error('tunnel disconnected'));
      this.pending.clear();
      clearInterval(this.pingTimer);
      this.pingTimer = null;
      this.options.onPublished({});
      if (!this.stopped) this.scheduleReconnect();
    });

    this.hub = new StreamHub(socket, (header, data) => this.handleFrame(header, data), 'client-ctrl');
    this.hub.send({
      t: 'hello', version: PROTOCOL_VERSION,
      token: this.options.token, role: 'client',
    });
  }

  scheduleReconnect() {
    this.setState('reconnecting');
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(delay * 2, this.options.reconnectMaxMs);
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  handleFrame(header, data) {
    if (header.t === 'welcome') {
      this.connected = true;
      this.reconnectDelay = this.options.reconnectMinMs;
      this.setState('connected');
      clearInterval(this.pingTimer);
      let pingSeq = 0;
      this.pingTimer = setInterval(() => {
        pingSeq += 1;
        this.hub?.send({ t: 'ping', id: pingSeq });
      }, this.options.pingIntervalMs);
      for (const tunnel of this.options.tunnels) {
        if (tunnel.enabled !== false) void this.register(tunnel);
      }
      return;
    }
    if (header.t === 'registered') {
      const entry = this.pending.get(header.requestId);
      if (entry) {
        this.pending.delete(header.requestId);
        entry.resolve(header);
      }
      this.activeRegistrations.set(header.name, {
        name: header.name,
        protocol: header.protocol,
        publicUrl: header.publicUrl,
        hostname: header.hostname,
        remotePort: header.remotePort,
      });
      this.options.onPublished(this.getState().registrations);
      if (entry?.spec) this.specs.set(entry.spec.name, { ...entry.spec, enabled: true });
      return;
    }
    if (header.t === 'error') {
      const entry = this.pending.get(header.requestId);
      if (entry) {
        this.pending.delete(header.requestId);
        entry.reject(new Error(header.message || 'tunnel registration failed'));
      } else {
        this.options.logger(`tunnel server error (${header.code ?? 'unknown'}): ${header.message ?? ''}`);
      }
      return;
    }
    if (header.t === 'open') {
      this.hub?.reserveStream(header.streamId);
      void this.openLocal(header.streamId, header.name);
      return;
    }
    if (header.t === 'data' || header.t === 'window' || header.t === 'end') {
      this.hub?.handleFrame(header, data);
    }
  }

  register(tunnel) {
    if (!this.hub || !this.connected) return Promise.reject(new Error('tunnel client is not connected'));
    let subdomain = tunnel.subdomain || '';
    try {
      subdomain = sanitizeSubdomain(subdomain);
    } catch (error) {
      return Promise.reject(error);
    }
    const requestId = ++this.requestSeq;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject, spec: tunnel });
      const ok = this.hub.send({
        t: 'register', requestId,
        name: tunnel.name,
        protocol: tunnel.protocol === 'tcp' ? 'tcp' : 'http',
        subdomain,
        remotePort: tunnel.remotePort ?? 0,
        localHost: tunnel.localHost || '127.0.0.1',
        localPort: Number(tunnel.localPort),
      });
      if (!ok) {
        this.pending.delete(requestId);
        reject(new Error('tunnel control channel closed'));
      }
    });
  }

  async openLocal(streamId, name) {
    const tunnel = this.specs.get(name);
    if (!tunnel) {
      this.hub?.send({ t: 'error', streamId, code: 'unknown_tunnel', message: `unknown tunnel ${name}` });
      return;
    }
    const localHost = tunnel.localHost || '127.0.0.1';
    const localPort = Number(tunnel.localPort);
    const socket = net.connect({ host: localHost, port: localPort, allowHalfOpen: true });
    socket.setNoDelay(true);
    socket.once('connect', () => {
      this.hub?.attachStream(streamId, socket);
    });
    socket.once('error', () => {
      this.hub?.endStream(streamId, 'local_connect_failed');
      closeQuietly(socket);
    });
  }
}

/** Generate a random shared token suitable for the relay server config. */
export function generateToken() {
  return randomBytes(18).toString('base64url');
}

export function encodeHelloFrame(header) {
  return encodeFrame(header);
}
