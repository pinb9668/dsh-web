#!/usr/bin/env node
/**
 * Standalone relay runner — lets the same tunnel protocol run on a public VPS
 * without installing DeepSeek Harness there.
 *
 *   node lib/standalone.js server --token SECRET --public-host vps.example.com \
 *     --port 7000 --public-http-port 8080
 *
 *   node lib/standalone.js client --server vps.example.com:7000 --token SECRET \
 *     --tunnel web=http:127.0.0.1:3000:demo
 *
 * Tunnel syntax: name=protocol:localHost:localPort[:subdomainOrRemotePort]
 */

import { TunnelServer, TunnelClient, generateToken } from './tunnel.js';

function parseArgs(argv) {
  const args = {};
  const list = [];
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (!item.startsWith('--')) continue;
    const eq = item.indexOf('=');
    const key = item.slice(2, eq < 0 ? undefined : eq);
    const value = eq < 0 ? argv[++i] : item.slice(eq + 1);
    if (key === 'tunnel') list.push(value);
    else args[key] = value;
  }
  args.tunnels = list;
  return args;
}

function parseTunnel(text, index) {
  const [name, rest = 'http:127.0.0.1:3000'] = String(text).split('=');
  const [protocol = 'http', localHost = '127.0.0.1', localPort = '3000', extra = ''] = rest.split(':');
  return {
    name: name || `tunnel-${index + 1}`,
    protocol,
    localHost,
    localPort: Number(localPort),
    subdomain: protocol === 'tcp' ? '' : extra,
    remotePort: protocol === 'tcp' ? Number(extra || 0) : 0,
  };
}

function main() {
  const [mode, ...argv] = process.argv.slice(2);
  const args = parseArgs(argv);
  if (mode !== 'server' && mode !== 'client') {
    console.error('Usage: standalone.js server|client [options]');
    process.exit(1);
  }
  const token = args.token ?? (mode === 'server' ? generateToken() : '');
  if (mode === 'server' && !args.token) console.log(`Generated token: ${token}`);
  const logger = message => console.log(`[dsh-tunnel] ${message}`);

  if (mode === 'server') {
    const server = new TunnelServer({
      host: args.host ?? '0.0.0.0',
      port: Number(args.port ?? 7000),
      publicBindHost: args['public-bind-host'] ?? '0.0.0.0',
      publicHost: args['public-host'] ?? 'localhost',
      publicHttpPort: Number(args['public-http-port'] ?? 8080),
      token,
      remotePortStart: Number(args['remote-port-start'] ?? 20000),
      remotePortEnd: Number(args['remote-port-end'] ?? 20100),
      tlsCert: args['tls-cert'] ?? '',
      tlsKey: args['tls-key'] ?? '',
      logger,
    });
    server.listen().then(addr => {
      console.log(`Relay ready: control ${addr.controlPort}, public HTTP ${addr.httpPort}, host ${addr.publicHost}`);
    }).catch(error => {
      console.error(error.message);
      process.exit(1);
    });
    return;
  }

  const client = new TunnelClient({
    server: args.server ?? '127.0.0.1:7000',
    token,
    tls: Boolean(args.tls),
    tunnels: args.tunnels.map(parseTunnel),
    logger,
    onPublished: published => console.log('Published:', JSON.stringify(published)),
    onState: state => console.log(`Connection: ${state.state}`),
  });
  client.start();
}

main();
