/**
 * @morgan9668/dsh-web — browser half: Settings > DSH remote session control.
 *
 * Uses only host theme tokens (--dsw-alias-*) and a same-origin management API
 * exposed by the Host half on ctx.webServer.
 */

window.__ModuleLoader__.load({
  id: '@morgan9668/dsh-web',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef } = React;
    const module = { exports: {} };
    const exports = module.exports;
    const NS = 'dsh-tunnel';
    const API = '/api/dsh-tunnel';
    const CPOLAR_WEBSITE = 'https://www.cpolar.com/';
    const STAR_REPO = 'https://github.com/pinb9668/dsh-web';

    // 与 @morgan9668/dsh-task-notify 的 .tn-btn-star 保持完全一致。
    const STAR_CSS = `
.tn-btn-star {
  padding: 6px 14px; font-size: 12.5px; font-family: inherit; font-weight: 600;
  color: #fff; cursor: pointer; flex: none; white-space: nowrap;
  border: none; border-radius: 8px;
  background-image: linear-gradient(135deg, #2563eb 0%, #4f46e5 55%, #7c3aed 100%);
  background-size: 160% 160%;
  background-position: 0% 50%;
  box-shadow: 0 1px 6px rgba(37, 99, 235, .35);
  transition: background-position .25s ease, box-shadow .25s ease, transform .12s ease;
}
.tn-btn-star:hover {
  background-position: 100% 50%;
  box-shadow: 0 2px 10px rgba(79, 70, 229, .45);
}
.tn-btn-star:active { transform: translateY(1px); }
.tn-btn-star:disabled { opacity: .6; cursor: default; transform: none; }
@media (prefers-reduced-motion: reduce) {
  .tn-btn-star { transition: box-shadow .2s ease; }
  .tn-btn-star:active { transform: none; }
}
`;

    const DICT = {
      en: {
        nav: 'DSH remote session control',
        title: 'DSH remote session control',
        subtitle: 'Open the full DSH workspaces, sessions and conversations from a public address, and manage local service tunnels.',
        loading: 'Loading tunnel status…',
        refresh: 'Refresh',
        connection: 'Connection',
        stateConnected: 'Connected',
        stateConnecting: 'Connecting',
        stateReconnecting: 'Reconnecting',
        stateListening: 'Relay listening',
        stateStopped: 'Stopped',
        stateOff: 'Relay off (public tunnels only)',
        relay: 'Relay',
        publicHost: 'Public host',
        httpPort: 'Public HTTP port',
        tokenSet: 'Token configured',
        tokenMissing: 'No token (open relay)',
        role: 'Mode',
        roleClient: 'Client only',
        roleBoth: 'Local relay + client',
        roleServer: 'Relay server only',
        roleNone: 'Off — public tunnels only',
        editConnection: 'Edit connection',
        saveConnection: 'Save connection',
        cancel: 'Cancel',
        savedReload: 'Saved. The plugin reloads with the new connection settings.',
        saveUnavailable: 'Connection settings cannot be saved here in this profile; edit cordis.patch.yml instead.',
        bindHost: 'Control bind host',
        controlPort: 'Control port',
        tokenHint: 'Leave blank to keep the current token.',
        clearToken: 'Clear token',
        portHint: '0 = random port',
        tunnels: 'Tunnels',
        empty: 'No tunnels yet. Add one below or ask the agent to call tunnel_manage.',
        name: 'Name',
        protocol: 'Protocol',
        localTarget: 'Local target',
        publicUrl: 'Public URL',
        status: 'Status',
        actions: 'Actions',
        active: 'Active',
        disabled: 'Disabled',
        connecting: 'Connecting',
        pending: 'Waiting',
        error: 'Error',
        provider: 'Provider',
        providerRelay: 'Self-hosted relay (needs a public server)',
        providerSsh: 'SSH reverse tunnel (localhost.run, no account)',
        providerCloudflared: 'Cloudflare Quick Tunnel (trycloudflare.com)',
        providerCpolar: 'Cpolar official relay (requires a Cpolar Authtoken)',
        providerHint: 'Public providers dial out from this machine, so no public IP is needed. The HTTPS URL is assigned by the third-party service, is random, and may change on reconnect; traffic passes through that service.',
        trustHint: 'When the local target is the DSH Web port, its public hostname is registered in DSH trusted hosts automatically. You still sign in with your normal DSH token on the public URL.',
        publicLoginLink: 'Open with login →',
        publicLoginHint: '“Open with login” opens this Host with a one-time login token: the browser gets the normal DSH cookie for that public hostname, then shows every workspace, session and chat exactly as in DSH. The bare URL still requires login. The link changes when the tunnel reconnects and must not be shared.',
        publicEntry: 'Remote access to DSH',
        openPublicUi: 'Open public DSH UI (auto sign-in)',
        openAndCopy: 'Copy & open (auto sign-in)',
        copyLoginLink: 'Copy tokenized link',
        copied: 'Copied',
        copyFailed: 'Copy failed',
        otherServices: 'Other local services (Cpolar / SSH / Cloudflare)',
        otherServicesHint: 'Expose another local HTTP service through Cpolar, SSH or Cloudflare; this does not affect the DSH entry above.',
        publicEntryHint: '“Copy & open” copies the tokenized address to the clipboard and opens it in a new tab. This always points to the tunnel’s current public address and signs this browser in once with DSH’s normal login token. Afterwards the bare address shows the full workspace → session → chat interface for 30 days in that browser. Free tunnel hostnames rotate on reconnect, so come back here for the latest address. The copied tokenized link grants owner access; do not share it.',
        publicEntryWaiting: 'No public DSH tunnel is active yet. When the tunnel connects, its current address and login button appear here.',
        tokenExpiresHint: 'Token and login link are valid until {date}. After expiry, or when DSH restarts, a new token is generated automatically.',
        tokenExpiresUnknown: 'The token is regenerated automatically after expiry or when DSH restarts.',
        localMappingsTitle: 'Local port 51611 tunnel mappings',
        localMappingsEmpty: 'No tunnel currently maps local port 51611.',
        mappingProvider: 'Provider',
        cpolarTokenTitle: 'Cpolar authtoken settings',
        cpolarTokenLabel: 'Cpolar authtoken',
        cpolarTokenPlaceholder: 'Paste your Cpolar authtoken; it saves automatically',
        cpolarTokenHint: 'Sign up and log in at cpolar.com, then copy your tunnel Authtoken from the “验证” menu and paste it above.',
        cpolarTokenSourceUser: 'using your authtoken',
        cpolarTokenSourceDefault: 'using default authtoken',
        cpolarTokenSourceNone: 'no authtoken configured',
        useDefaultToken: 'Reset to default authtoken',
        copyAndOpenCpolar: 'Copy & open Cpolar website',
        cpolarFixedTitle: 'Fixed public address',
        cpolarSubdomainLabel: 'Cpolar subdomain or custom domain',
        cpolarSubdomainPlaceholder: 'e.g. my-dsh or https://dsh.example.com',
        cpolarSubdomainHint: 'Free Cpolar addresses change on reconnect. Enter a reserved Cpolar subdomain (Basic plan or above) or a custom domain already CNAME-mapped to Cpolar; the tunnel reconnects with that fixed address.',
        cpolarSubdomainSave: 'Save & pin',
        cpolarSubdomainSaved: 'Saved. Reconnecting the tunnel with the fixed address…',
        cpolarFixedCurrent: 'Current public address: {url}',
        cpolarFixedModeRandom: 'random',
        cpolarFixedModeFixed: 'fixed',
        cpolarFixedInvalid: 'Enter a valid subdomain or domain, for example my-dsh or https://dsh.example.com.',
        savingToken: 'Saving automatically…',
        tokenSaved: 'Saved',
        tokenSaveFailed: 'Save failed: {message}',
        enable: 'Enable',
        disable: 'Disable',
        edit: 'Edit',
        remove: 'Remove',
        addTitle: 'Add a tunnel',
        editTitle: 'Edit tunnel',
        subdomain: 'Subdomain',
        subdomainHint: 'Optional; generated automatically if blank.',
        remotePort: 'Public TCP port',
        remotePortHint: '0 = auto-assign.',
        localHost: 'Local host',
        localPort: 'Local port',
        add: 'Add tunnel',
        saveTunnel: 'Save tunnel',
        adding: 'Saving…',
        hint: 'Agent tools: tunnel_status and tunnel_manage.',
        loadError: 'Could not load tunnel status: {message}',
        saveError: 'Failed: {message}',
        confirmRemove: 'Remove tunnel "{name}"?',
        dismiss: 'Dismiss',
        // Star 按钮
        star: '★ Star this repo',
        starring: '★ Working…',
        starTip: 'Star this repository using this machine’s GitHub credentials, then open the repo page',
        starAlready: 'You already starred this repository — thank you!',
        starDone: 'Starred using “{source}” — thank you!',
        starSourceLocal: 'local credentials',
        starFailed: 'Could not star',
      },
      zh: {
        nav: 'DSH远程会话控制',
        title: 'DSH远程会话控制',
        subtitle: '通过公网地址打开完整的 DSH 工作区、会话与对话，并管理本地服务端口穿透。',
        loading: '正在读取隧道状态…',
        refresh: '刷新',
        connection: '连接状态',
        stateConnected: '已连接',
        stateConnecting: '连接中',
        stateReconnecting: '重连中',
        stateListening: '中继监听中',
        stateStopped: '未运行',
        stateOff: '中继已关闭（仅使用公网隧道）',
        relay: '中继地址',
        publicHost: '公网域名',
        httpPort: '公网 HTTP 端口',
        tokenSet: '已配置令牌',
        tokenMissing: '未配置令牌（开放中继）',
        role: '运行模式',
        roleClient: '仅客户端',
        roleBoth: '本机中继 + 客户端',
        roleServer: '仅中继服务端',
        roleNone: '关闭（仅使用公网隧道）',
        editConnection: '编辑连接',
        saveConnection: '保存连接',
        cancel: '取消',
        savedReload: '已保存，插件将按新连接配置重新加载。',
        saveUnavailable: '当前配置无法在界面保存，请编辑 cordis.patch.yml。',
        bindHost: '控制监听地址',
        controlPort: '控制端口',
        tokenHint: '留空表示保持现有令牌。',
        clearToken: '清除令牌',
        portHint: '0 = 随机端口',
        tunnels: '隧道列表',
        empty: '还没有隧道。可在下方添加，或让 Agent 调用 tunnel_manage。',
        name: '名称',
        protocol: '协议',
        localTarget: '本地目标',
        publicUrl: '公网地址',
        status: '状态',
        actions: '操作',
        active: '在线',
        disabled: '已停用',
        connecting: '连接中',
        pending: '等待中',
        error: '出错',
        provider: '公网通道',
        providerRelay: '自建中继（需要公网服务器）',
        providerSsh: 'SSH 反向隧道（localhost.run，免账号）',
        providerCloudflared: 'Cloudflare Quick Tunnel（trycloudflare.com）',
        providerCpolar: 'Cpolar 官方中继（需填写 Cpolar Authtoken）',
        providerHint: '公网通道由本机主动向外拨号，不需要公网 IP。HTTPS 地址由第三方服务分配，随机生成，重连后可能变化；流量会经过该第三方服务。',
        trustHint: '当本地目标是 DSH Web 端口时，会自动把公网域名写入 DSH 可信主机列表；通过公网地址访问仍需使用 DSH 正常令牌登录。',
        publicLoginLink: '带登录直接打开 →',
        publicLoginHint: '「带登录直接打开」会把当前公网地址和 DSH 的一次性登录令牌一起打开：浏览器为该公网域名写入正常 DSH 登录 Cookie 后，直接显示与 DSH 相同的所有工作区、会话和对话界面。裸地址仍需登录；该链接在隧道重连换域名后失效，请勿分享。',
        publicEntry: '远程访问DSH入口',
        openPublicUi: '打开公网 DSH 界面（自动登录）',
        openAndCopy: '复制并打开（自动登录）',
        copyLoginLink: '复制带登录地址',
        copied: '已复制',
        copyFailed: '复制失败',
        otherServices: '其他本地端口穿透（Cpolar / SSH / Cloudflare）',
        otherServicesHint: '通过 Cpolar、SSH 或 Cloudflare 把本机其他 HTTP 服务暴露到公网；不影响上方 DSH 入口。',
        publicEntryHint: '“复制并打开”会先把带登录令牌的地址复制到剪贴板，再在新标签页打开。入口始终指向隧道的当前公网地址，并用 DSH 正常登录令牌让这个浏览器登录一次；之后直接访问该地址即可看到完整的工作区 → 会话 → 对话界面（Cookie 30 天有效）。免费隧道重连会换域名，所以请回到这里点最新入口；复制出的带登录地址等同于账号访问权，请勿分享。',
        publicEntryWaiting: '公网 DSH 隧道尚未上线。连接成功后，这里会出现当前地址和登录按钮。',
        tokenExpiresHint: 'Token 及登录链接有效期至 {date}，到期后将自动重新生成。',
        tokenExpiresUnknown: 'Token 在到期或 DSH 重启后将自动重新生成。',
        localMappingsTitle: '本地 51611 端口内网穿透映射',
        localMappingsEmpty: '当前没有映射到本地 51611 端口的隧道。',
        mappingProvider: '公网通道',
        cpolarTokenTitle: 'Cpolar authtoken 配置',
        cpolarTokenLabel: 'Cpolar authtoken',
        cpolarTokenPlaceholder: '粘贴你的 Cpolar authtoken，自动保存',
        cpolarTokenHint: '注册并登录 cpolar 后，在「验证」菜单复制隧道 Authtoken，粘贴到上方即可。',
        cpolarTokenSourceUser: '使用自定义 authtoken',
        cpolarTokenSourceDefault: '使用默认 authtoken',
        cpolarTokenSourceNone: '未配置 authtoken',
        useDefaultToken: '恢复使用默认 authtoken',
        copyAndOpenCpolar: '复制并打开cpolar官网',
        cpolarFixedTitle: '固定公网地址',
        cpolarSubdomainLabel: 'Cpolar 二级子域名或自定义域名',
        cpolarSubdomainPlaceholder: '如 my-dsh 或 https://dsh.example.com',
        cpolarSubdomainHint: '免费版公网地址会在重连后变化。填写 cpolar 后台预留的二级子域名（基础套餐及以上），或已 CNAME 到 cpolar 的自定义域名；保存后隧道会按固定地址重连。',
        cpolarSubdomainSave: '保存并固定',
        cpolarSubdomainSaved: '已保存，隧道正在按固定地址重连…',
        cpolarFixedCurrent: '当前公网地址：{url}',
        cpolarFixedModeRandom: '随机',
        cpolarFixedModeFixed: '固定',
        cpolarFixedInvalid: '请输入有效的子域名或域名，例如 my-dsh 或 https://dsh.example.com。',
        savingToken: '正在自动保存…',
        tokenSaved: '已保存',
        tokenSaveFailed: '保存失败：{message}',
        enable: '启用',
        disable: '停用',
        edit: '编辑',
        remove: '删除',
        addTitle: '新增隧道',
        editTitle: '编辑隧道',
        subdomain: '子域名',
        subdomainHint: '可选；留空则自动分配。',
        remotePort: '公网 TCP 端口',
        remotePortHint: '0 = 自动分配。',
        localHost: '本地主机',
        localPort: '本地端口',
        add: '添加隧道',
        saveTunnel: '保存隧道',
        adding: '保存中…',
        hint: 'Agent 可用工具：tunnel_status 与 tunnel_manage。',
        loadError: '读取隧道状态失败：{message}',
        saveError: '操作失败：{message}',
        confirmRemove: '确定删除隧道「{name}」？',
        dismiss: '关闭',
        // Star 按钮
        star: '★ 点个 star 吧',
        starring: '★ 处理中…',
        starTip: '用本机 GitHub 凭据给这个仓库点星，然后打开仓库页',
        starAlready: '这个仓库你之前已经点过了，谢谢！',
        starDone: '已用「{source}」点星，谢谢！',
        starSourceLocal: '本机凭据',
        starFailed: '点星失败',
      },
    };

    const localeListeners = new Set();
    let translate = (key, vars) => {
      const template = DICT.en[key] ?? key;
      return vars ? template.replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? '')) : template;
    };
    function bindTranslator(active) {
      const lang = String(active ?? 'en').toLowerCase().startsWith('zh') ? 'zh' : 'en';
      translate = (key, vars) => {
        const template = DICT[lang][key] ?? DICT.en[key] ?? key;
        return vars ? template.replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? '')) : template;
      };
      for (const listener of localeListeners) {
        try { listener(); } catch { /* ignore */ }
      }
    }
    const t = (key, vars) => translate(key, vars);

    const providerLabel = provider => ({
      relay: t('providerRelay'), ssh: t('providerSsh'), cloudflared: t('providerCloudflared'), cpolar: t('providerCpolar'),
    }[provider] ?? provider);

    async function callApi(path, options = {}) {
      const response = await fetch(`${API}${path}`, {
        headers: { 'content-type': 'application/json' },
        ...options,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.ok === false) throw new Error(data.error || `HTTP ${response.status}`);
      return data;
    }

    async function copyToClipboard(text) {
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text);
          return true;
        }
      } catch {
        // Fall through to the textarea fallback (for non-secure origins).
      }
      try {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        area.style.pointerEvents = 'none';
        document.body.appendChild(area);
        area.focus();
        area.select();
        const ok = document.execCommand('copy');
        area.remove();
        return ok;
      } catch {
        return false;
      }
    }

    const s = {
      page: { padding: '20px 24px 28px', maxWidth: 900, color: 'var(--dsw-alias-label-primary)' },
      head: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 16 },
      title: { fontSize: 18, fontWeight: 600, margin: 0 },
      sub: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', marginTop: 4 },
      card: {
        background: 'var(--dsw-alias-bg-layer-1)',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 10,
        padding: 16,
        marginBottom: 16,
      },
      cardTitle: { fontSize: 14, fontWeight: 600, marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
      row: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
      label: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', minWidth: 104 },
      value: { fontSize: 12, fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace' },
      btn: {
        background: 'var(--dsw-alias-bg-layer-2)',
        border: '1px solid var(--dsw-alias-border-l1)',
        color: 'var(--dsw-alias-label-primary)',
        borderRadius: 7,
        padding: '6px 11px',
        fontSize: 12,
        cursor: 'pointer',
      },
      primary: {
        // --dsw-alias-brand-primary is near-black in light and near-white in dark,
        // so use the base background as the contrasting ink in both themes.
        background: 'var(--dsw-alias-brand-primary)',
        border: '1px solid var(--dsw-alias-border-l1)',
        color: 'var(--dsw-alias-bg-base)',
        borderRadius: 7,
        padding: '7px 14px',
        fontSize: 12,
        fontWeight: 600,
        cursor: 'pointer',
      },
      input: {
        background: 'var(--dsw-alias-bg-base)',
        border: '1px solid var(--dsw-alias-border-l1)',
        color: 'var(--dsw-alias-label-primary)',
        borderRadius: 7,
        padding: '6px 9px',
        fontSize: 12,
        minWidth: 0,
        boxSizing: 'border-box',
        width: '100%',
      },
      select: {
        background: 'var(--dsw-alias-bg-base)',
        border: '1px solid var(--dsw-alias-border-l1)',
        color: 'var(--dsw-alias-label-primary)',
        borderRadius: 7,
        padding: '6px 9px',
        fontSize: 12,
        width: '100%',
      },
      pill: {
        display: 'inline-block',
        borderRadius: 999,
        padding: '2px 8px',
        fontSize: 11,
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-secondary)',
      },
      ok: { color: 'var(--dsw-alias-state-success-primary)' },
      warn: { color: 'var(--dsw-alias-state-warn-primary)' },
      err: { color: 'var(--dsw-alias-state-error-primary)' },
      banner: {
        padding: '8px 12px',
        borderRadius: 8,
        fontSize: 12,
        marginBottom: 12,
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-2)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
      },
      tableWrap: { overflowX: 'auto' },
      table: { width: '100%', minWidth: 680, borderCollapse: 'collapse', fontSize: 12 },
      th: {
        textAlign: 'left', padding: '7px 8px', color: 'var(--dsw-alias-label-secondary)',
        borderBottom: '1px solid var(--dsw-alias-border-l1)', fontWeight: 500,
      },
      td: { padding: '9px 8px', borderBottom: '1px solid var(--dsw-alias-border-l1)', verticalAlign: 'middle' },
      link: { color: 'var(--dsw-alias-brand-primary)', textDecoration: 'underline' },
      formGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10, marginTop: 10 },
      field: { display: 'flex', flexDirection: 'column', gap: 4 },
      fieldLabel: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' },
      hint: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)', marginTop: 10 },
      check: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 },
    };

    function StatusPill({ status }) {
      const text = {
        active: t('active'), disabled: t('disabled'),
        connecting: t('connecting'), pending: t('pending'),
        error: t('error'), reconnecting: t('connecting'),
      }[status] ?? status;
      const cls = status === 'active' ? s.ok : status === 'error' ? s.err : status === 'connecting' ? s.warn : null;
      return h('span', { style: { ...s.pill, ...(cls ?? {}) } }, text);
    }

    function ConnectionCard({ status, onSaved }) {
      const [editing, setEditing] = useState(false);
      const [draft, setDraft] = useState({});
      const [clearToken, setClearToken] = useState(false);
      const [busy, setBusy] = useState(false);
      const [notice, setNotice] = useState('');
      const ctrl = status?.control ?? {};
      const canSave = Boolean(ctrl.canSaveConnection);

      const startEdit = () => {
        setDraft({
          role: status?.role ?? 'client',
          server: ctrl.server ?? '',
          token: '',
          publicHost: ctrl.publicHost ?? '',
          bindHost: '127.0.0.1',
          bindPort: ctrl.controlPort ?? '',
          publicHttpPort: ctrl.publicHttpPort ?? '',
        });
        setClearToken(false);
        setNotice('');
        setEditing(true);
      };

      const save = async () => {
        setBusy(true);
        setNotice('');
        try {
          const body = { role: draft.role, server: draft.server, publicHost: draft.publicHost };
          if (clearToken) body.token = '';
          else if (draft.token) body.token = draft.token;
          if (draft.bindPort !== '') body.bindPort = Number(draft.bindPort);
          if (draft.publicHttpPort !== '') body.publicHttpPort = Number(draft.publicHttpPort);
          if (draft.bindHost) body.bindHost = draft.bindHost;
          await callApi('/connection', { method: 'POST', body: JSON.stringify(body) });
          setEditing(false);
          setNotice(t('savedReload'));
          onSaved?.();
        } catch (error) {
          setNotice(t('saveError', { message: error.message }));
        } finally {
          setBusy(false);
        }
      };

      const roleText = {
        client: t('roleClient'), both: t('roleBoth'), server: t('roleServer'), none: t('roleNone'),
      }[status?.role] ?? status?.role;

      const stateLabel = {
        connected: t('stateConnected'), connecting: t('stateConnecting'),
        reconnecting: t('stateReconnecting'), listening: t('stateListening'),
        stopped: t('stateStopped'), off: t('stateOff'),
      }[ctrl.state] ?? ctrl.state;
      const relayUp = ctrl.connected || ctrl.state === 'listening' || ctrl.state === 'off';

      return h('div', { style: s.card }, [
        h('div', { style: s.cardTitle }, [
          t('connection'),
          h('span', { style: s.pill }, roleText),
          h('span', { style: { ...s.pill, ...(relayUp ? s.ok : s.warn) } }, stateLabel),
        ]),
        h('div', { style: { ...s.row, marginBottom: 6 } }, [
          h('span', { style: s.label }, t('relay')),
          h('span', { style: s.value }, ctrl.server ?? '-'),
        ]),
        h('div', { style: { ...s.row, marginBottom: 6 } }, [
          h('span', { style: s.label }, t('publicHost')),
          h('span', { style: s.value }, ctrl.publicHost ?? '-'),
          h('span', { style: s.label, marginLeft: 16 }, t('httpPort')),
          h('span', { style: s.value }, String(ctrl.publicHttpPort ?? '-')),
        ]),
        h('div', { style: s.row }, [
          h('span', { style: s.label }, 'Token'),
          h('span', { style: { ...s.pill, ...(ctrl.tokenConfigured ? s.ok : s.err) } },
            ctrl.tokenConfigured ? t('tokenSet') : t('tokenMissing')),
          h('button', {
            type: 'button', style: { ...s.btn, marginLeft: 'auto' },
            disabled: !canSave,
            title: canSave ? undefined : t('saveUnavailable'),
            onClick: editing ? () => setEditing(false) : startEdit,
          }, editing ? t('cancel') : t('editConnection')),
        ]),
        status?.manageTrustedHosts ? h('div', { style: s.hint }, t('trustHint')) : null,
        !canSave ? h('div', { style: s.hint }, t('saveUnavailable')) : null,
        notice ? h('div', { style: s.banner, role: 'status', 'aria-live': 'polite' }, notice) : null,
        editing ? h('div', null, [
          h('div', { style: s.formGrid }, [
            h('label', { style: s.field }, [
              h('span', { style: s.fieldLabel }, t('role')),
              h('select', {
                style: s.select, value: draft.role ?? 'client',
                onChange: e => setDraft({ ...draft, role: e.target.value }),
              }, [
                h('option', { value: 'none' }, t('roleNone')),
                h('option', { value: 'client' }, t('roleClient')),
                h('option', { value: 'both' }, t('roleBoth')),
                h('option', { value: 'server' }, t('roleServer')),
              ]),
            ]),
            h('label', { style: s.field }, [
              h('span', { style: s.fieldLabel }, t('relay')),
              h('input', { style: s.input, value: draft.server ?? '', placeholder: 'vps.example.com:7000',
                onChange: e => setDraft({ ...draft, server: e.target.value }) }),
            ]),
            h('label', { style: s.field }, [
              h('span', { style: s.fieldLabel }, 'Token'),
              h('input', { style: s.input, type: 'password', value: draft.token ?? '', placeholder: '••••••',
                disabled: clearToken,
                onChange: e => setDraft({ ...draft, token: e.target.value }) }),
            ]),
            h('label', { style: s.field }, [
              h('span', { style: s.fieldLabel }, t('publicHost')),
              h('input', { style: s.input, value: draft.publicHost ?? '',
                onChange: e => setDraft({ ...draft, publicHost: e.target.value }) }),
            ]),
            h('label', { style: s.field }, [
              h('span', { style: s.fieldLabel }, t('bindHost')),
              h('input', { style: s.input, value: draft.bindHost ?? '', placeholder: '0.0.0.0',
                onChange: e => setDraft({ ...draft, bindHost: e.target.value }) }),
            ]),
            h('label', { style: s.field }, [
              h('span', { style: s.fieldLabel }, t('controlPort')),
              h('input', { style: s.input, type: 'number', min: 0, max: 65535,
                value: draft.bindPort ?? '', onChange: e => setDraft({ ...draft, bindPort: e.target.value }) }),
            ]),
            h('label', { style: s.field }, [
              h('span', { style: s.fieldLabel }, t('httpPort')),
              h('input', { style: s.input, type: 'number', min: 0, max: 65535,
                value: draft.publicHttpPort ?? '', onChange: e => setDraft({ ...draft, publicHttpPort: e.target.value }) }),
            ]),
          ]),
          h('div', { style: { ...s.row, marginTop: 10 } }, [
            h('label', { style: s.check }, [
              h('input', { type: 'checkbox', checked: clearToken,
                onChange: e => setClearToken(e.target.checked) }),
              t('clearToken'),
            ]),
            h('span', { style: s.hint, marginTop: 0 }, t('tokenHint') + ' ' + t('portHint')),
          ]),
          h('div', { style: { marginTop: 10 } },
            h('button', { type: 'button', style: s.primary, disabled: busy, onClick: save },
              busy ? '…' : t('saveConnection'))),
        ]) : null,
      ]);
    }

    function TunnelTable({ tunnels, busy, onAction, onEdit }) {
      if (!tunnels.length) return h('div', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12 } }, t('empty'));
      return h('div', { style: s.tableWrap }, h('table', { style: s.table }, [
        h('thead', null, h('tr', null, [
          h('th', { style: s.th }, t('name')),
          h('th', { style: s.th }, t('protocol')),
          h('th', { style: s.th }, t('localTarget')),
          h('th', { style: s.th }, t('publicUrl')),
          h('th', { style: s.th }, t('status')),
          h('th', { style: s.th }, t('actions')),
        ])),
        h('tbody', null, tunnels.map(item => {
          const isHttp = /^https?:\/\//i.test(item.publicUrl ?? '');
          return h('tr', { key: item.name }, [
            h('td', { style: s.td }, h('strong', null, item.name)),
            h('td', { style: s.td }, [
              h('span', { style: s.pill }, item.protocol.toUpperCase()),
              item.provider && item.provider !== 'relay'
                ? h('div', { style: { fontSize: 10, color: 'var(--dsw-alias-label-secondary)', marginTop: 3 } }, providerLabel(item.provider))
                : null,
            ]),
            h('td', { style: { ...s.td, ...s.value } }, `${item.localHost}:${item.localPort}`),
            h('td', { style: { ...s.td, ...s.value } }, [
              item.publicUrl
                ? isHttp
                  ? h('a', { style: s.link, href: item.publicUrl, target: '_blank', rel: 'noreferrer' }, item.publicUrl)
                  : item.publicUrl
                : h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, '—'),
              item.publicLoginUrl
                ? h('div', { style: { marginTop: 5 } },
                  h('a', {
                    style: { ...s.link, fontSize: 11, fontWeight: 500 },
                    href: item.publicLoginUrl, target: '_blank', rel: 'noreferrer',
                  }, t('publicLoginLink')))
                : null,
            ]),
            h('td', { style: s.td }, h(StatusPill, { status: item.status })),
            h('td', { style: s.td }, h('div', { style: { ...s.row, gap: 6 } }, [
              h('button', {
                type: 'button', style: s.btn, disabled: busy,
                onClick: () => onAction('/tunnels/toggle', { name: item.name, enabled: !item.enabled }),
              }, item.enabled ? t('disable') : t('enable')),
              h('button', {
                type: 'button', style: s.btn, disabled: busy,
                onClick: () => onEdit(item),
              }, t('edit')),
              h('button', {
                type: 'button', style: s.btn, disabled: busy,
                onClick: () => {
                  if (window.confirm(t('confirmRemove', { name: item.name }))) {
                    onAction('/tunnels/remove', { name: item.name });
                  }
                },
              }, t('remove')),
            ])),
          ]);
        })),
      ]));
    }

    function TunnelForm({ editing, busy, onAction, onDone }) {
      const [form, setForm] = useState({
        name: '', provider: 'cpolar', protocol: 'http', localHost: '127.0.0.1', localPort: '',
        subdomain: '', remotePort: '0',
      });
      useEffect(() => {
        if (!editing) return;
        setForm({
          name: editing.name,
          provider: editing.provider ?? 'relay',
          protocol: editing.protocol,
          localHost: editing.localHost,
          localPort: String(editing.localPort),
          subdomain: editing.subdomain ?? '',
          remotePort: String(editing.remotePort ?? 0),
        });
      }, [editing]);
      const update = key => e => setForm({ ...form, [key]: e.target.value });
      const updateProvider = e => {
        const provider = e.target.value;
        setForm({ ...form, provider, protocol: provider === 'relay' ? form.protocol : 'http' });
      };
      const isRelay = form.provider === 'relay';
      const showSubdomain = isRelay || form.provider === 'cpolar';
      const submit = e => {
        e.preventDefault();
        const body = {
          name: form.name.trim(),
          provider: form.provider,
          protocol: isRelay ? form.protocol : 'http',
          localHost: form.localHost.trim() || '127.0.0.1',
          localPort: Number(form.localPort),
          enabled: true,
        };
        if (showSubdomain) {
          if (form.protocol === 'http') body.subdomain = form.subdomain.trim();
          else body.remotePort = Number(form.remotePort || 0);
        } else if (isRelay) {
          body.remotePort = Number(form.remotePort || 0);
        }
        onAction('/tunnels', body).then(ok => {
          if (ok) {
            if (editing) onDone();
            else setForm({ ...form, name: '', localPort: '', subdomain: '', remotePort: '0' });
          }
        });
      };
      return h('form', { onSubmit: submit }, [
        h('div', { style: s.cardTitle }, editing ? t('editTitle') : t('otherServices')),
        !editing ? h('div', { style: s.hint }, t('otherServicesHint')) : null,
        h('div', { style: s.formGrid }, [
          h('label', { style: s.field }, [
            h('span', { style: s.fieldLabel }, t('name')),
            h('input', { style: s.input, required: true, value: form.name, readOnly: Boolean(editing),
              onChange: update('name'), placeholder: 'my-app' }),
          ]),
          h('label', { style: s.field }, [
            h('span', { style: s.fieldLabel }, t('provider')),
            h('select', { style: s.select, value: form.provider, onChange: updateProvider }, [
              h('option', { value: 'cpolar' }, t('providerCpolar')),
              h('option', { value: 'ssh' }, t('providerSsh')),
              h('option', { value: 'cloudflared' }, t('providerCloudflared')),
            ]),
          ]),
          h('label', { style: s.field }, [
            h('span', { style: s.fieldLabel }, t('protocol')),
            isRelay
              ? h('select', { style: s.select, value: form.protocol, onChange: update('protocol') }, [
                h('option', { value: 'http' }, 'HTTP'),
                h('option', { value: 'tcp' }, 'TCP'),
              ])
              : h('input', { style: s.input, value: 'HTTP', readOnly: true }),
          ]),
          h('label', { style: s.field }, [
            h('span', { style: s.fieldLabel }, t('localHost')),
            h('input', { style: s.input, value: form.localHost, onChange: update('localHost') }),
          ]),
          h('label', { style: s.field }, [
            h('span', { style: s.fieldLabel }, t('localPort')),
            h('input', { style: s.input, type: 'number', min: 1, max: 65535, required: true,
              value: form.localPort, onChange: update('localPort'), placeholder: '3000' }),
          ]),
          !showSubdomain
            ? null
            : form.protocol === 'http'
            ? h('label', { style: s.field }, [
              h('span', { style: s.fieldLabel }, t('subdomain')),
              h('input', { style: s.input, value: form.subdomain, onChange: update('subdomain'),
                placeholder: form.provider === 'cpolar' ? t('cpolarSubdomainPlaceholder') : 'my-app' }),
            ])
            : h('label', { style: s.field }, [
              h('span', { style: s.fieldLabel }, t('remotePort')),
              h('input', { style: s.input, type: 'number', min: 0, max: 65535,
                value: form.remotePort, onChange: update('remotePort') }),
            ]),
        ]),
        !isRelay ? h('div', { style: s.hint }, t('providerHint')) : null,
        form.provider === 'cpolar' ? h('div', { style: s.hint }, t('cpolarSubdomainHint')) : null,
        h('div', { style: { marginTop: 12, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
          h('button', { type: 'submit', style: s.primary, disabled: busy },
            busy ? t('adding') : (editing ? t('saveTunnel') : t('add'))),
          editing ? h('button', { type: 'button', style: s.btn, disabled: busy, onClick: onDone }, t('cancel')) : null,
          h('span', { style: s.hint, marginTop: 0 }, !isRelay ? null : form.protocol === 'http' ? t('subdomainHint') : t('remotePortHint'))),
      ]);
    }

    function formatDateOnly(value) {
      if (!value) return '';
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return '';
      const pad = number => String(number).padStart(2, '0');
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    }

    const providerShort = provider => ({
      relay: 'Relay', ssh: 'SSH', cloudflared: 'Cloudflare', cpolar: 'Cpolar',
    }[provider] ?? provider);

    function PortMappingList({ tunnels }) {
      const rows = (tunnels ?? []).filter(item => Number(item.localPort) === 51611);
      return h('div', { style: s.card }, [
        h('div', { style: s.cardTitle }, t('localMappingsTitle')),
        rows.length === 0
          ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } }, t('localMappingsEmpty'))
          : h('div', { style: s.tableWrap }, h('table', { style: { ...s.table, minWidth: 620 } }, [
            h('thead', null, h('tr', null, [
              t('name'), t('mappingProvider'), t('localTarget'), t('publicUrl'), t('status'),
            ].map(label => h('th', { key: label, style: s.th }, label)))),
            h('tbody', null, rows.map(item => h('tr', { key: item.name }, [
              h('td', { style: s.td }, h('strong', null, item.name)),
              h('td', { style: s.td }, h('span', { style: s.pill }, providerShort(item.provider))),
              h('td', { style: { ...s.td, ...s.value } }, `${item.localHost}:${item.localPort}`),
              h('td', { style: { ...s.td, ...s.value, wordBreak: 'break-all' } }, item.publicUrl || '—'),
              h('td', { style: s.td }, h(StatusPill, { status: item.status })),
            ]))),
          ])),
      ]);
    }

    function CpolarTokenConfig({ tokenInfo, onChanged }) {
      const [focused, setFocused] = useState(false);
      const [value, setValue] = useState('');
      const [saving, setSaving] = useState(false);
      const [saved, setSaved] = useState(false);
      const [error, setError] = useState('');
      const [siteCopied, setSiteCopied] = useState(false);
      const [siteCopyFailed, setSiteCopyFailed] = useState(false);
      const timer = useRef(null);
      const save = useCallback(async (raw, reset = false) => {
        if (timer.current) { clearTimeout(timer.current); timer.current = null; }
        const token = String(raw ?? '').trim();
        if (!reset && !token) {
          setFocused(false);
          setValue('');
          return;
        }
        setSaving(true);
        setSaved(false);
        setError('');
        try {
          await callApi('/cpolar-token', {
            method: 'POST',
            body: JSON.stringify(reset ? { reset: true } : { token }),
          });
          setFocused(false);
          setValue('');
          setSaved(true);
          await onChanged?.();
        } catch (err) {
          setError(err.message);
        } finally {
          setSaving(false);
        }
      }, [onChanged]);
      useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
      const source = tokenInfo?.source ?? 'none';
      const masked = tokenInfo?.masked || '';
      const handleChange = event => {
        const next = event.target.value;
        setValue(next);
        setSaved(false);
        setError('');
        if (timer.current) clearTimeout(timer.current);
        if (next.trim().length >= 8) {
          timer.current = setTimeout(() => { void save(next); }, 1000);
        }
      };
      const handleBlur = () => {
        if (value.trim().length >= 8) {
          void save(value);
        } else {
          if (timer.current) { clearTimeout(timer.current); timer.current = null; }
          setFocused(false);
          setValue('');
        }
      };
      const copyAndOpenSite = () => {
        setSiteCopied(false);
        setSiteCopyFailed(false);
        void copyToClipboard(CPOLAR_WEBSITE).then(copied => {
          setSiteCopied(copied);
          setSiteCopyFailed(!copied);
        });
      };
      return h('div', {
        style: { marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--dsw-alias-border-l1)' },
      }, [
        h('div', { style: s.cardTitle }, [
          t('cpolarTokenTitle'),
          h('a', {
            href: CPOLAR_WEBSITE,
            target: '_blank',
            rel: 'noopener noreferrer',
            style: {
              ...s.pill,
              textDecoration: 'none',
              cursor: 'pointer',
              background: 'var(--dsw-alias-brand-primary)',
              borderColor: 'var(--dsw-alias-brand-primary)',
              color: 'var(--dsw-alias-bg-base)',
              fontWeight: 600,
            },
            onClick: copyAndOpenSite,
          }, t('copyAndOpenCpolar')),
        ]),
        h('label', { style: s.field }, [
          h('span', { style: s.fieldLabel }, t('cpolarTokenLabel')),
          h('input', {
            style: s.input,
            type: 'text',
            value: focused ? value : masked,
            placeholder: focused ? t('cpolarTokenPlaceholder') : (masked || t('cpolarTokenPlaceholder')),
            onFocus: () => { setFocused(true); setValue(''); setSaved(false); setError(''); },
            onChange: handleChange,
            onBlur: handleBlur,
            onKeyDown: event => {
              if (event.key === 'Enter') {
                event.preventDefault();
                if (value.trim().length >= 8) void save(value);
              }
            },
            spellCheck: false,
            autoComplete: 'off',
            'aria-label': t('cpolarTokenLabel'),
          }),
        ]),
        h('div', { style: s.hint }, t('cpolarTokenHint')),
        h('div', { style: s.row }, [
          source === 'user'
            ? h('button', {
              type: 'button', style: { ...s.btn, marginTop: 6 }, disabled: saving,
              onClick: () => { void save('', true); },
            }, t('useDefaultToken'))
            : null,
          saving ? h('span', { style: { ...s.hint, marginTop: 6 } }, t('savingToken')) : null,
          saved ? h('span', { style: { ...s.hint, marginTop: 6, ...s.ok } }, t('tokenSaved')) : null,
        ]),
        siteCopied ? h('div', { style: { ...s.hint, ...s.ok } }, t('copied')) : null,
        siteCopyFailed ? h('div', { style: { ...s.hint, ...s.err } }, t('copyFailed')) : null,
        error ? h('div', { style: { ...s.hint, ...s.err } }, t('tokenSaveFailed', { message: error })) : null,
      ]);
    }

    function parseCpolarFixedAddress(input) {
      const text = String(input ?? '').trim();
      if (!text) return { subdomain: '', hostname: '' };
      let host = text;
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
        try { host = new URL(text).hostname; } catch { return null; }
      } else if (text.includes('/')) {
        try { host = new URL(`https://${text}`).hostname; } catch { return null; }
      }
      host = host.toLowerCase().replace(/\.$/, '');
      if (!host) return null;
      const cpolar = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.cpolar\.(?:cn|top|io|com)$/.exec(host);
      if (cpolar) return { subdomain: cpolar[1], hostname: '' };
      if (/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host)) return { subdomain: host, hostname: '' };
      if (/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host)) {
        return { subdomain: '', hostname: host };
      }
      return null;
    }

    function CpolarFixedDomain({ tunnels, onAction }) {
      const target = (tunnels ?? []).find(item => item.provider === 'cpolar' && Number(item.localPort) === 51611);
      const configured = target?.hostname || target?.subdomain || '';
      const [value, setValue] = useState(configured);
      const [saved, setSaved] = useState(false);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      useEffect(() => { setValue(configured); }, [configured]);
      if (!target) return null;
      const save = async () => {
        const parsed = parseCpolarFixedAddress(value);
        if (!parsed) {
          setError(t('cpolarFixedInvalid'));
          return;
        }
        setBusy(true);
        setSaved(false);
        setError('');
        try {
          const ok = await onAction('/tunnels', {
            name: target.name,
            provider: 'cpolar',
            protocol: 'http',
            localHost: target.localHost,
            localPort: target.localPort,
            subdomain: parsed.subdomain,
            hostname: parsed.hostname,
            enabled: target.enabled !== false,
          });
          if (ok) setSaved(true);
        } finally {
          setBusy(false);
        }
      };
      return h('div', {
        style: { marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--dsw-alias-border-l1)' },
      }, [
        h('div', { style: s.cardTitle }, [
          t('cpolarFixedTitle'),
          h('span', { style: s.pill }, configured ? t('cpolarFixedModeFixed') : t('cpolarFixedModeRandom')),
        ]),
        h('div', { style: { ...s.row, alignItems: 'flex-end' } }, [
          h('label', { style: { ...s.field, flex: '1 1 220px' } }, [
            h('span', { style: s.fieldLabel }, t('cpolarSubdomainLabel')),
            h('input', {
              style: s.input,
              value: value,
              placeholder: t('cpolarSubdomainPlaceholder'),
              spellCheck: false,
              autoComplete: 'off',
              onChange: event => { setValue(event.target.value); setSaved(false); },
              onKeyDown: event => { if (event.key === 'Enter') { event.preventDefault(); void save(); } },
            }),
          ]),
          h('button', {
            type: 'button', style: { ...s.btn, marginBottom: 1 }, disabled: busy,
            onClick: () => { void save(); },
          }, t('cpolarSubdomainSave')),
        ]),
        h('div', { style: s.hint }, t('cpolarFixedCurrent', { url: target.publicUrl || '—' })),
        h('div', { style: s.hint }, t('cpolarSubdomainHint')),
        saved ? h('div', { style: { ...s.hint, ...s.ok } }, t('cpolarSubdomainSaved')) : null,
        error ? h('div', { style: { ...s.hint, ...s.err } }, error) : null,
        target.error ? h('div', { style: { ...s.hint, ...s.err } }, target.error) : null,
      ]);
    }

    function PublicEntry({ tunnels, onAction }) {
      const entries = (tunnels ?? []).filter(item => item.publicLoginUrl && item.publicUrl);
      const [copiedName, setCopiedName] = useState(null);
      const [copyFailed, setCopyFailed] = useState(false);
      const copyLink = async item => {
        const copied = await copyToClipboard(item.publicLoginUrl);
        setCopiedName(copied ? item.name : null);
        setCopyFailed(!copied);
      };
      return h('div', { style: s.card }, [
        h('div', { style: s.cardTitle }, t('publicEntry')),
        entries.length === 0
          ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' } }, t('publicEntryWaiting'))
          : entries.map(item => h('div', { key: item.name, style: { marginBottom: 10 } }, [
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' } }, [
              h('strong', { style: { fontSize: 12 } }, item.name),
              h('span', { style: { ...s.value, wordBreak: 'break-all' } }, item.publicUrl),
              h('a', {
                href: item.publicLoginUrl, target: '_blank', rel: 'noreferrer',
                onClick: () => { void copyLink(item); },
                style: { ...s.primary, textDecoration: 'none', display: 'inline-block' },
              }, t('openAndCopy')),
            ]),
            h('div', {
              style: {
                marginTop: 8,
                padding: '10px 12px',
                borderRadius: 8,
                background: 'var(--dsw-alias-bg-layer-2)',
                border: '1px solid var(--dsw-alias-border-l1)',
              },
            }, [
              h('div', {
                style: { ...s.value, fontSize: 12, wordBreak: 'break-all', userSelect: 'all', lineHeight: 1.55 },
              }, item.publicLoginUrl),
              h('div', { style: { ...s.hint, marginTop: 6 } },
                item.publicLoginUrlExpiresAt
                  ? t('tokenExpiresHint', { date: formatDateOnly(item.publicLoginUrlExpiresAt) })
                  : t('tokenExpiresUnknown')),
            ]),
            copiedName === item.name
              ? h('div', { style: { ...s.hint, ...s.ok } }, t('copied'))
              : null,
            copyFailed ? h('div', { style: { ...s.hint, color: 'var(--dsw-alias-state-error-primary)' } }, t('copyFailed')) : null,
          ])),
        h(CpolarFixedDomain, { tunnels, onAction }),
        h(PortMappingList, { tunnels }),
      ]);
    }

    function TunnelSettings() {
      const [status, setStatus] = useState(null);
      const [loadError, setLoadError] = useState('');
      const [actionError, setActionError] = useState('');
      const [busy, setBusy] = useState(false);
      const [, setLocaleTick] = useState(0);
      const mounted = useRef(true);
      const inFlight = useRef(false);
      const [starring, setStarring] = useState(false);
      const [starMsg, setStarMsg] = useState('');

      useEffect(() => {
        const listener = () => { if (mounted.current) setLocaleTick(n => n + 1); };
        localeListeners.add(listener);
        return () => localeListeners.delete(listener);
      }, []);

      const load = useCallback(async () => {
        try {
          const data = await callApi('/status');
          if (mounted.current) {
            setStatus(data);
            setLoadError('');
          }
        } catch (err) {
          if (mounted.current) setLoadError(err.message);
        }
      }, []);

      useEffect(() => {
        mounted.current = true;
        void load();
        const timer = setInterval(() => { void load(); }, 5000);
        return () => {
          mounted.current = false;
          clearInterval(timer);
        };
      }, [load]);

      const onAction = useCallback(async (path, body) => {
        if (inFlight.current) return false;
        inFlight.current = true;
        setBusy(true);
        setActionError('');
        try {
          await callApi(path, { method: 'POST', body: JSON.stringify(body) });
          await load();
          return true;
        } catch (err) {
          if (mounted.current) setActionError(t('saveError', { message: err.message }));
          return false;
        } finally {
          inFlight.current = false;
          if (mounted.current) setBusy(false);
        }
      }, [load]);

      /**
       * 「点个 star」：让 Host 用本机 GitHub 凭据点星，然后打开仓库页。
       * 先点星、再开页面，避免新标签页抢走焦点导致看不到回执；
       * 无论成功与否都打开仓库页，用户至少还能自己点 Star。
       */
      const runStar = useCallback(async () => {
        setStarring(true);
        setStarMsg('');
        try {
          const data = await callApi('/star', { method: 'POST' });
          if (data?.already) setStarMsg(t('starAlready'));
          else if (data?.ok) setStarMsg(t('starDone', { source: data.source ?? t('starSourceLocal') }));
          else setStarMsg(data?.detail ?? t('starFailed'));
        } catch (err) {
          setStarMsg(`${t('starFailed')}：${err.message}`);
        } finally {
          setStarring(false);
          try {
            window.open(STAR_REPO, '_blank', 'noopener');
          } catch {
            /* 弹窗被拦截就算了，回执里已经有结论 */
          }
        }
      }, []);

      return h('div', { style: s.page }, [
        h('div', { style: s.head }, [
          h('div', { style: { flex: '1 1 auto', minWidth: 0 } }, [
            h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 12 } }, [
              h('h2', { style: { ...s.title, flex: '1 1 auto', minWidth: 0, margin: 0 } }, t('title')),
              h('button', {
                type: 'button',
                className: 'tn-btn-star',
                onClick: runStar,
                disabled: starring,
                title: t('starTip'),
              }, starring ? t('starring') : t('star')),
            ]),
            h('div', { style: s.sub }, t('subtitle')),
          ]),
        ]),
        starMsg !== '' ? h('div', { style: s.hint, role: 'status' }, starMsg) : null,
        loadError ? h('div', {
          style: { ...s.banner, color: 'var(--dsw-alias-state-error-primary)' },
          role: 'alert',
        }, t('loadError', { message: loadError })) : null,
        actionError ? h('div', {
          style: { ...s.banner, color: 'var(--dsw-alias-state-error-primary)' },
          role: 'alert', 'aria-live': 'polite',
        }, [
          h('span', null, actionError),
          h('button', { type: 'button', style: s.btn, onClick: () => setActionError('') }, t('dismiss')),
        ]) : null,
        !status && !loadError
          ? h('div', { style: s.card, role: 'status' }, t('loading'))
          : [
            h(CpolarTokenConfig, { key: 'cpolar-token', tokenInfo: status?.cpolarToken, onChanged: load }),
            h(PublicEntry, { key: 'entry', tunnels: status?.tunnels, onAction }),
            h('div', { key: 'form', style: s.card },
              h(TunnelForm, { editing: null, busy, onAction, onDone: () => {} })),
          ],
        h('div', { style: s.hint }, t('hint')),
      ]);
    }

    const NAV_ICON = 'data:image/png;base64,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'

    exports.inject = ['slots', 'locale'];
    exports.name = NS;
    exports.apply = function apply(ctx) {
      ctx.effect(() => {
        const dispose = ctx.locale.register(NS, { en: DICT.en, zh: DICT.zh });
        const refresh = () => {
          try { bindTranslator(ctx.locale.getLocale()?.active); } catch { /* keep current */ }
        };
        refresh();
        const unsubscribe = ctx.locale.subscribe?.(refresh);
        return () => {
          try { unsubscribe?.(); } catch { /* already disposed */ }
          try { dispose?.(); } catch { /* already disposed */ }
        };
      }, 'dsh-tunnel: dictionaries');

      ctx.effect(() => {
        const style = document.createElement('style');
        style.textContent = STAR_CSS;
        document.head.appendChild(style);
        return () => style.remove();
      }, 'dsh-tunnel: star button style');

      ctx.slots.inject('settings.section', () => ctx.slots.register(
        { name: 'settings.section', id: NS, order: 38, label: () => t('nav'), locale: NS },
        () => h(TunnelSettings),
      ));

      ctx.slots.inject('settings.section.icon', () => ctx.slots.register(
        { name: 'settings.section.icon', id: NS, locale: NS },
        props => h('img', {
          src: NAV_ICON,
          width: typeof props?.size === 'number' ? props.size : 16,
          height: typeof props?.size === 'number' ? props.size : 16,
          alt: '',
          style: { display: 'block' },
        }),
      ));
    };
    return module.exports;
  },
});
