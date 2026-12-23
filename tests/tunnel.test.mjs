import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { TunnelServer, TunnelClient } from '../lib/tunnel.js';

function listen(server, port = 0, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise(resolve => server.close(() => resolve()));
}

function waitFor(fn, timeoutMs = 5000, label = 'condition') {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const value = fn();
      if (value) return resolve(value);
      if (Date.now() - start > timeoutMs) return reject(new Error(`timed out waiting for ${label}`));
      setTimeout(check, 30);
    };
    check();
  });
}

function httpRequest(port, host, path = '/hello', method = 'GET', body = '') {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, method, path, agent: false,
      headers: { Host: host, 'Content-Length': Buffer.byteLength(body) },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function tcpEcho(port, payload) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const chunks = [];
    socket.on('data', c => chunks.push(c));
    socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    socket.on('error', reject);
    socket.on('connect', () => socket.end(payload));
  });
}

async function main() {
  const localHttp = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Tunnel-Probe': 'ok' });
      res.end(JSON.stringify({
        url: req.url, host: req.headers.host, method: req.method,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
  });
  const localHttpPort = await listen(localHttp);

  const localTcp = net.createServer(socket => socket.pipe(socket));
  const localTcpPort = await listen(localTcp);

  const token = 'e2e-secret-token';
  const relay = new TunnelServer({
    host: '127.0.0.1', port: 0,
    publicBindHost: '127.0.0.1', publicHost: 'dsh.test', publicHttpPort: 0,
    token, remotePortStart: 24000, remotePortEnd: 24050,
  });
  const addr = await relay.listen();

  // A wrong token must be rejected.
  const bad = new TunnelClient({ server: `127.0.0.1:${addr.controlPort}`, token: 'wrong' });
  await assert.rejects(
    () => Promise.race([
      bad.register({ name: 'bad', protocol: 'http', localPort: localHttpPort }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('bad client not rejected')), 3000)),
    ]),
  );
  bad.stop();

  const client = new TunnelClient({
    server: `127.0.0.1:${addr.controlPort}`,
    token,
    tunnels: [
      { name: 'web', protocol: 'http', subdomain: 'demo', localHost: '127.0.0.1', localPort: localHttpPort },
      { name: 'echo', protocol: 'tcp', remotePort: 0, localHost: '127.0.0.1', localPort: localTcpPort },
    ],
  });
  client.start();
  await waitFor(() => client.activeRegistrations.size === 2, 5000, 'tunnel registration');

  const web = client.activeRegistrations.get('web');
  const echo = client.activeRegistrations.get('echo');
  assert.equal(web.hostname, 'demo.dsh.test');
  assert.ok(echo.remotePort > 0);

  const get = await httpRequest(addr.httpPort, 'demo.dsh.test:8080', '/hello?x=1');
  assert.equal(get.status, 200);
  assert.equal(get.headers['x-tunnel-probe'], 'ok');
  assert.deepEqual(JSON.parse(get.body), { url: '/hello?x=1', host: 'demo.dsh.test:8080', method: 'GET', body: '' });

  const post = await httpRequest(addr.httpPort, 'demo.dsh.test', '/submit', 'POST', 'payload-123');
  assert.equal(post.status, 200);
  assert.equal(JSON.parse(post.body).body, 'payload-123');

  const missing = await httpRequest(addr.httpPort, 'unknown.dsh.test', '/');
  assert.equal(missing.status, 404);

  const big = 'A'.repeat(2 * 1024 * 1024);
  const bigRes = await httpRequest(addr.httpPort, 'demo.dsh.test', '/big', 'POST', big);
  assert.equal(bigRes.status, 200);
  assert.equal(JSON.parse(bigRes.body).body.length, big.length);

  assert.equal(await tcpEcho(echo.remotePort, 'tcp-hello'), 'tcp-hello');

  const extra = await client.register({ name: 'extra', protocol: 'http', subdomain: 'second', localPort: localHttpPort });
  assert.equal(extra.hostname, 'second.dsh.test');
  const extraRes = await httpRequest(addr.httpPort, 'second.dsh.test', '/extra');
  assert.equal(extraRes.status, 200);

  client.stop();
  relay.close();
  await close(localHttp);
  await close(localTcp);
  console.log('ALL TUNNEL TESTS PASSED');
}

setTimeout(() => { console.error('WATCHDOG TIMEOUT'); process.exit(2); }, 30_000);
main().then(() => process.exit(0)).catch(error => {
  console.error(error);
  process.exit(1);
});
