# DSH remote session control (`@morgan9668/dsh-web`)

A self-hosted, cpolar-style reverse tunnel plugin for DeepSeek Harness. It exposes local services to the public internet and gives the agent and Web UI the same management operations.

## Providers

Each tunnel has a `provider` that decides how its public URL is obtained:

| Provider | How it works | Needs public IP? | URL stability |
|---|---|---|---|
| `ssh` | Spawns `ssh -R 80:<localHost>:<localPort> nokey@localhost.run`; the SSH relay returns a random `https://<id>.app.lhr.life` URL | No (outbound SSH only) | Ephemeral; URL changes on reconnect; free tier is shared/throttled |
| `cloudflared` | Runs `cloudflared tunnel --url http://<localHost>:<localPort>` (Quick Tunnel) | No | Ephemeral `trycloudflare.com` URL while the process runs; no account needed |
| `cpolar` | Runs the official Cpolar client `cpolar http <localHost>:<localPort> -authtoken=...`; public URL comes from Cpolar's relay nodes | No (outbound client connection) | Stable/assigned hostname depends on your Cpolar plan; requires `cpolarAuthtoken` |
| `relay` | Built-in multiplexed protocol (`lib/tunnel.js`): HTTP virtual hosts or public TCP ports via a relay you run | Yes — relay must run on a public VPS | Stable if `publicHost`/ports are stable |

The default configuration (`cordis.patch.yml`) uses `role: none` plus one `cpolar` tunnel named `dsh-web` targeting `127.0.0.1:51611`. Visiting its public URL without a cookie returns DSH's login page (401).

## Opening the full DSH Web UI through the public URL

In **Settings → DSH远程会话控制**, an active HTTP tunnel that targets this Host's own Web port appears in **Public access to DSH**. The **Copy & open (auto sign-in)** button copies the tokenized public URL to the clipboard and opens it in a new tab. The tokenized link is displayed directly with its expiry date. Opening it once makes DSH set its normal `dsh-auth-*` cookie for that public hostname (30 days), redirect to `./`, and load the complete DSH Web UI — workspaces, session hierarchy, and chat. Subsequent visits to the bare URL in that browser work while the cookie is valid.

- The login link changes whenever the tunnel reconnects with a new random hostname; open the link from Settings again (or use a stable self-hosted relay).
- Treat the login link as a password: it grants full DSH owner access. Never share it; don't put it in screenshots or public notes.
- DSH's browser-trust fence (`dsh-client-connection` `trustedHosts`) is updated at runtime by the plugin for the active public hostname; no config edit and no Connection plugin restart happens, so open conversations are not interrupted on reconnect.

## Settings page and agent tools

- **Settings → DSH remote session control**: public DSH access entry with copy-and-open tokenized login link, plus a focused form for exposing other local HTTP ports through Cpolar, SSH or Cloudflare Quick Tunnel. Connection configuration and the tunnel list are not shown on this page; use the agent tools or profile configuration when needed.
- The page lists tunnel mappings for local port 51611 and provides a **Cpolar Authtoken** input. Entering your own Authtoken auto-saves and overrides the configured fallback; after saving it is displayed masked (first 4 + `*****` + last 3). The hint links the workflow to cpolar's registration/login flow and the dashboard's 「验证」 menu, and the **复制并打开cpolar官网 / Copy & open Cpolar website** button copies `https://www.cpolar.com/` and opens it in a new tab.
- **Cpolar address note**: free cpolar accounts receive a random hostname that changes on reconnect or after 24 hours; the cpolar server rejects fixed subdomains on the free plan with a plan-upgrade error, so the settings page does not expose a fixed-address field. A reserved subdomain (Basic plan or above) or a custom domain CNAME-mapped to cpolar can still be set through the `tunnel_manage` agent tool (`subdomain` / `hostname`), and the plugin passes `-subdomain` / `-hostname` to the cpolar client.
- **DSH Web port auto-sync**: DSH may choose a different localhost port on each start. The plugin updates the `dsh-web` tunnel's `localPort` to the live Web port automatically, so the public URL always reaches the current DSH Web UI and the tokenized “copy & open” login button stays available.
- **Cpolar client auto-install (Windows and macOS)**: on first use of a Cpolar tunnel, if no configured, bundled, or PATH client is found, the plugin downloads the official cpolar 3.3.12 archive for the current OS/architecture into the DSH profile and installs a per-user executable under `dsh-tunnel/cpolar/3.3.12/`. Windows extracts the bundled MSI with `msiexec /a`; macOS extracts the official `cpolar` binary and marks it executable. No administrator password or system-wide install is required. A custom `cpolarPath` is always respected and never replaced.
- Agent tools: `tunnel_status` (status + public URLs; includes `publicLoginUrl` for a DSH-targeting tunnel) and `tunnel_manage` (`list`, `add`, `remove`, `enable`, `disable`).
- Host API: `/api/dsh-tunnel/{status,tunnels,tunnels/remove,tunnels/toggle,cpolar-token,connection}` on the DSH Web origin.

## Self-hosted relay for long-term use

The free SSH/Quick Tunnel providers are convenient for a quick session but are third-party public services with no uptime guarantee. For stable long-term access, run the relay on a machine that has a public address:

```sh
# On the public VPS
node lib/standalone.js server --token YOUR_SECRET --public-host vps.example.com \
  --port 7000 --public-http-port 8080
```

Then set on this machine's profile:

```yaml
role: both          # or client to connect to an external relay; or server only
server: vps.example.com:7000
token: YOUR_SECRET
publicHost: vps.example.com
bindHost: 0.0.0.0   # on the VPS; open the firewall / security group for 7000 and 8080
publicBindHost: 0.0.0.0
publicHttpPort: 8080
manageTrustedHosts: true
```

and define a relay tunnel, e.g. `provider: relay`, `subdomain: dsh`, `localPort: 51611`, plus TCP tunnels (`protocol: tcp`, `remotePort: 20022`, `localPort: 22`) as needed. The public HTTP URL is then `http://<subdomain>.<publicHost>:<publicHttpPort>`; put HTTPS in front (reverse proxy) or use a stable named Cloudflare/Cpolar tunnel for a permanent HTTPS address. `tcp` tunnels only work with `provider: relay`.

## Configuration reference (`cordis.patch.yml`)

| Field | Meaning |
|---|---|
| `role` | `none` (no built-in relay), `client`, `server`, `both` (local relay + client) |
| `server`, `token`, `tls` | Relay address and shared secret for client/built-in relay |
| `publicHost`, `bindHost`, `bindPort`, `publicBindHost`, `publicHttpPort` | Relay listener and public virtual-host settings |
| `remotePortStart` / `remotePortEnd` | Port range auto-assigned to relay TCP tunnels |
| `sshHost` / `sshUser` / `sshPort` | SSH reverse-tunnel service (default `localhost.run`, user `nokey`, port 22); `sshPath` overrides the binary path |
| `cloudflaredPath` | Path to `cloudflared` for `provider: cloudflared` (default `tools/cloudflared.exe` bundled if present, else PATH) |
| `cpolarPath` / `cpolarInstallDir` / `cpolarAuthtoken` / `cpolarRegion` | Optional explicit Cpolar client path (never auto-replaced), optional per-user auto-install directory (default `$DSH_PROFILE_DIR/dsh-tunnel/cpolar/3.3.12`), the Authtoken from your Cpolar dashboard, and optional region flag. Without `cpolarPath`, the plugin reuses an installed/bundled/PATH client or downloads the official Windows/macOS release automatically. |
| `manageTrustedHosts` | Register active public hostnames in DSH's live Connection trusted hosts (default true) |
| `tunnels` | Initial definitions; runtime edits persist in `dsh-tunnel.json` in the profile/data directory |

## Security notes

- An empty relay `token` lets any client register tunnels. Use a strong shared token before exposing the relay beyond loopback.
- The relay binds loopback in the shipped patch. Do not expose it publicly without TLS/strong token.
- The tokenized public login link is sensitive; public URLs without the cookie still require DSH authentication.

## Tests

`tests/tunnel.test.mjs`, `tests/manager.test.mjs`, `tests/trusted-hosts.test.mjs`, `tests/public-provider.test.mjs`, `tests/cpolar-runtime.test.mjs` run with Node 22+ or the running Electron runtime with `ELECTRON_RUN_AS_NODE=1`.
