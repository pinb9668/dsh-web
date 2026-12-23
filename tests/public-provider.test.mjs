import https from 'node:https';
import { SshPublicProvider } from '../lib/public-provider.js';

function fetchStatus(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 15000 }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('timeout', () => { req.destroy(new Error('request timed out')); });
    req.on('error', reject);
  });
}

async function main() {
  const targetPort = Number(process.argv[2] || 51611);
  let latest = null;
  const provider = new SshPublicProvider({ reconnectMinMs: 1000, reconnectMaxMs: 5000 }, {
    name: 'probe', provider: 'ssh', protocol: 'http', localHost: '127.0.0.1', localPort: targetPort,
  });
  provider.options = { reconnectMinMs: 1000, reconnectMaxMs: 5000, onChange: info => {
    latest = info;
    console.log('STATE', JSON.stringify(info));
  } };
  provider.start();
  try {
    const deadline = Date.now() + 30000;
    while (!latest?.url) {
      if (Date.now() > deadline) throw new Error(`no public URL within 30s (state=${latest?.state}, error=${latest?.error})`);
      await new Promise(r => setTimeout(r, 250));
    }
  } catch (error) {
    provider.stop();
    throw error;
  }
  console.log('PUBLIC_URL', latest.url);
  try {
    const status = await fetchStatus(latest.url);
    console.log('PUBLIC_HTTP_STATUS', status);
  } catch (error) {
    console.log('FETCH_ERROR', error.message);
  }
  provider.stop();
  console.log('STOPPED', provider.getState().state);
}

main().then(() => process.exit(0)).catch(error => {
  console.error(error.message);
  process.exit(1);
});
