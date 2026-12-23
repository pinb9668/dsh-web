import assert from 'node:assert/strict';
import { TrustedHostsBridge } from '../lib/trusted-hosts.js';

const connection = { trustedHosts: ['already.example.com'], allowsRemoteAuthorities: false };
const logs = [];
const bridge = new TrustedHostsBridge({
  connectionProvider: () => connection,
  webPortProvider: () => 51611,
  logger: message => logs.push(message),
});

const endpoints = host => [{ name: 'dsh-web', active: true, hostname: host, localPort: 51611, localHost: '127.0.0.1' }];

await bridge.reconcile(endpoints('abc.app.lhr.life'));
assert.deepEqual(connection.trustedHosts, ['already.example.com', 'abc.app.lhr.life']);
assert.equal(bridge.updates, 1);
assert.equal(connection.allowsRemoteAuthorities, true);

// Identical reconcile must not duplicate entries.
await bridge.reconcile(endpoints('abc.app.lhr.life'));
assert.deepEqual(connection.trustedHosts, ['already.example.com', 'abc.app.lhr.life']);
assert.equal(bridge.updates, 1);

// Endpoints for other local ports must not be trusted in DSH.
await bridge.reconcile([{ name: 'other', active: true, hostname: 'other.app.lhr.life', localPort: 3000, localHost: '127.0.0.1' }]);
assert.deepEqual(connection.trustedHosts, ['already.example.com']);

// A new host replaces our previous managed host; user hosts survive.
await bridge.reconcile(endpoints('def.app.lhr.life'));
assert.deepEqual(connection.trustedHosts, ['already.example.com', 'def.app.lhr.life']);

// When the tunnel stops, only our host is removed.
await bridge.reconcile([]);
assert.deepEqual(connection.trustedHosts, ['already.example.com']);

// Simulate Connection service recreation: trust is re-applied on demand.
connection.trustedHosts = ['already.example.com'];
await bridge.reconcile(endpoints('def.app.lhr.life'));
assert.deepEqual(connection.trustedHosts, ['already.example.com', 'def.app.lhr.life']);

assert.equal(bridge.getDebug().lastError, null);
assert.ok(logs.length >= 4);
console.log('ALL TRUSTED-HOST TESTS PASSED');
