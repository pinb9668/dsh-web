import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TunnelManager } from '../lib/manager.js';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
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

async function main() {
  const local = http.createServer((_req, res) => res.end('local-ok'));
  const localPort = await listen(local);
  const dir = mkdtempSync(join(tmpdir(), 'dsh-tunnel-test-'));
  const manager = new TunnelManager({
    role: 'both',
    token: 'manager-test-token',
    publicHost: 'tunnel.localhost',
    bindHost: '127.0.0.1', bindPort: 0,
    publicBindHost: '127.0.0.1', publicHttpPort: 0,
    stateFile: join(dir, 'state.json'),
    tunnels: [{ name: 'demo', protocol: 'http', subdomain: 'demo', localPort }],
  });
  await manager.start();
  assert.equal(JSON.parse(readFileSync(manager.stateFile, 'utf8')).tunnels.length, 1);

  await waitFor(() => manager.status().tunnels[0]?.publicUrl, 5000, 'published URL');
  assert.equal(manager.status().tunnels[0].status, 'active');
  const publicPort = manager.status().control.publicHttpPort;

  const body = await new Promise((resolve, reject) => {
    http.get({
      host: '127.0.0.1', port: publicPort, path: '/',
      headers: { Host: 'demo.tunnel.localhost', Connection: 'close' }, agent: false,
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    }).on('error', reject);
  });
  assert.equal(body, 'local-ok');

  const added = manager.upsert({ name: 'second', protocol: 'http', subdomain: 'two', localPort });
  assert.equal(added.name, 'second');
  await waitFor(() => manager.status().tunnels.find(t => t.name === 'second')?.status === 'active', 5000, 'second tunnel');

  // Editing an existing tunnel's local target must re-register it on the relay.
  const local2 = http.createServer((_req, res) => res.end('second-ok'));
  const local2Port = await listen(local2);
  manager.upsert({ name: 'demo', localPort: local2Port });
  await waitFor(() => {
    const active = manager.client?.activeRegistrations.get('demo');
    return active && manager.client?.specs.get('demo')?.localPort === local2Port;
  }, 5000, 're-registered demo tunnel');
  const updatedBody = await new Promise((resolve, reject) => {
    http.get({
      host: '127.0.0.1', port: publicPort, path: '/',
      headers: { Host: 'demo.tunnel.localhost', Connection: 'close' }, agent: false,
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    }).on('error', reject);
  });
  assert.equal(updatedBody, 'second-ok');

  manager.setEnabled('second', false);
  assert.equal(manager.list().find(t => t.name === 'second').status, 'disabled');
  manager.setEnabled('second', true);
  manager.remove('second');
  assert.equal(manager.list().length, 1);

  manager.stop();
  await new Promise(resolve => local.close(resolve));
  await new Promise(resolve => local2.close(resolve));
  rmSync(dir, { recursive: true, force: true });
  console.log('ALL MANAGER TESTS PASSED');
}

setTimeout(() => { console.error('WATCHDOG TIMEOUT'); process.exit(2); }, 20_000);
main().then(() => process.exit(0)).catch(error => {
  console.error(error);
  process.exit(1);
});
