window.__ModuleLoader__.load({
  id: 'dsh-mobile-control-local',
  factory(require) {
    const { createElement: h, useEffect, useRef, useState } = require('react');
    const id = 'dsh-mobile-control-local';
    const dictionaries = {
      zh: {
        panel: '手机连接', description: '在手机上继续使用这台电脑的 DSH 会话。',
        service: '远程连接服务', running: '已开启', stopped: '已关闭',
        start: '开启连接', stop: '关闭连接', busy: '正在处理…', loading: '正在读取连接状态…',
        refresh: '刷新状态', connection: '连接信息', preview: '本机预览', open: '打开预览',
        pairing: '配对码', show: '显示配对码', hide: '隐藏', copy: '复制', copied: '已复制。',
        rotatePairing: '换配对码', pairingRotated: '配对码已更新。请用新配对码重新连接。',
        confirmRotate: '换配对码会断开这个入口下的所有已连接设备。确定继续？',
        clipboard: '复制失败，可选中文字手动复制。', setup: '首次配置',
        setupText: '电脑和手机加入同一个 Tailscale 私有网络后，在 Windows 管理员 PowerShell 中运行以下命令。',
        phoneHint: '用手机打开私有地址，再输入配对码。可以在浏览器菜单中添加到主屏幕。',
        stopHint: '关闭后，当前手机连接会断开。',
        ipv6: 'IPv6 直连', ipv6Start: '开启直连', ipv6Stop: '关闭直连',
        ipv6Hint: '在新版 Android App 的连接设置中选择 IPv6 直连，并使用下方地址和独立配对码。外网能否连通取决于两端网络的 IPv6 入站和出站。',
        ipv6Code: '直连配对码',
        'ipv6.off': '直连已关闭。', 'ipv6.no-address': '当前网络没有可用的公网 IPv6 地址。',
        'ipv6.no-certificate': '尚未为这台电脑准备直连证书和 Android App。',
        'ipv6.address-changed': '电脑的 IPv6 地址已变化。关闭后重新开启直连，再更新手机里的地址。',
        'error.direct-unavailable': '当前网络没有可用的公网 IPv6 地址。',
        'error.direct-certificate': '无法加载直连 HTTPS 证书。',
        'error.acl-unhardened': '凭据目录权限未通过检查。请在手机连接插件目录运行 node direct.mjs --fix-acl，再重试。',
        'error.direct-port-in-use': 'IPv6 直连端口 8443 已被占用。',
        'tailnet.private': '私有 HTTPS 地址', 'tailnet.missing': '这台电脑还未安装 Tailscale。',
        'tailnet.disconnected': 'Tailscale 尚未连接，请在 Windows 上登录。',
        'tailnet.unconfigured': 'Tailscale 已连接，尚未配置私有 HTTPS 入口。',
        'tailnet.unavailable': '暂时无法读取 Tailscale 状态。',
        'error.port-in-use': '端口已被占用。请关闭独立启动的手机服务后重试。',
        'error.inactive': '连接服务已关闭，请先开启。',
        'error.desktop-only': '请通过这台电脑上的 DSH 管理手机连接。',
        'error.service-error': '手机连接服务操作失败，请刷新状态后重试。',
        'error.request': '无法读取或更改连接状态，请刷新后重试。',
      },
      en: {
        panel: 'Phone connection', description: 'Continue this computer’s DSH conversations on your phone.',
        service: 'Remote connection service', running: 'On', stopped: 'Off',
        start: 'Start connection', stop: 'Stop connection', busy: 'Working…', loading: 'Reading connection status…',
        refresh: 'Refresh status', connection: 'Connection details', preview: 'Local preview', open: 'Open preview',
        pairing: 'Pairing code', show: 'Show pairing code', hide: 'Hide', copy: 'Copy', copied: 'Copied.',
        rotatePairing: 'Change pairing code', pairingRotated: 'Pairing code changed. Reconnect with the new code.',
        confirmRotate: 'Changing the pairing code disconnects every device on this connection. Continue?',
        clipboard: 'Could not copy. Select the text to copy it manually.', setup: 'First-time setup',
        setupText: 'Connect the computer and phone to the same private Tailscale network, then run this command in an administrator PowerShell.',
        phoneHint: 'Open the private address on your phone and enter the pairing code. You can add the page to your Home Screen.',
        stopHint: 'Turning the service off disconnects phones.',
        ipv6: 'Direct IPv6', ipv6Start: 'Start direct access', ipv6Stop: 'Stop direct access',
        ipv6Hint: 'Choose Direct IPv6 in the updated Android app and enter the address and separate pairing code below. Remote reachability depends on IPv6 access on both networks.',
        ipv6Code: 'Direct pairing code',
        'ipv6.off': 'Direct access is off.', 'ipv6.no-address': 'This network has no usable public IPv6 address.',
        'ipv6.no-certificate': 'This computer’s direct certificate and Android app are not configured.',
        'ipv6.address-changed': 'The computer’s IPv6 address changed. Restart direct access and update the address on the phone.',
        'error.direct-unavailable': 'This network has no usable public IPv6 address.',
        'error.direct-certificate': 'Could not load the direct HTTPS certificate.',
        'error.acl-unhardened': 'Credential folder permissions failed the check. Run node direct.mjs --fix-acl in the plugin folder, then retry.',
        'error.direct-port-in-use': 'The direct IPv6 port 8443 is already in use.',
        'tailnet.private': 'Private HTTPS address', 'tailnet.missing': 'Tailscale is not installed on this computer.',
        'tailnet.disconnected': 'Tailscale is disconnected. Sign in on Windows.',
        'tailnet.unconfigured': 'Tailscale is connected. Set up a private HTTPS address to continue.',
        'tailnet.unavailable': 'Could not read Tailscale status.',
        'error.port-in-use': 'The port is in use. Close the standalone phone service and try again.',
        'error.inactive': 'Start the connection service to continue.',
        'error.desktop-only': 'Manage the phone connection from DSH on this computer.',
        'error.service-error': 'The phone service operation failed. Refresh and try again.',
        'error.request': 'Could not read or change the connection status. Refresh and try again.',
      },
    };

    const styles = [
      '.dshmc-page{height:100%;width:100%;overflow:auto;padding:44px clamp(20px,6vw,78px);color:var(--dsw-alias-label-primary);box-sizing:border-box}',
      '.dshmc-content{max-width:760px;margin-inline:auto;display:grid;gap:20px}',
      '.dshmc-title{display:flex;align-items:center;gap:10px;margin:0 0 8px;font-size:25px;font-weight:650}',
      '.dshmc-page h2{font-size:16px;font-weight:640;margin:0}',
      '.dshmc-page p{margin:6px 0 0;font-size:13px;line-height:1.6;color:var(--dsw-alias-label-secondary)}',
      '.dshmc-card{border:1px solid var(--dsw-alias-border-l2);border-radius:16px;background:var(--dsw-alias-bg-layer-2);padding:18px}',
      '.dshmc-row{display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap}',
      '.dshmc-deck{display:grid;gap:12px}',
      '.dshmc-rule{border-top:1px solid var(--dsw-alias-border-l2);padding-top:12px}',
      '.dshmc-pill{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--dsw-alias-label-secondary)}',
      '.dshmc-dot{width:7px;height:7px;border-radius:100%;background:var(--dsw-alias-label-tertiary)}',
      '.dshmc-dot[data-on=true]{background:var(--dsw-alias-state-success-primary)}',
      '.dshmc-button{font:inherit;font-size:13px;padding:7px 11px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;cursor:pointer;color:var(--dsw-alias-label-primary);background:transparent;white-space:nowrap}',
      '.dshmc-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.dshmc-button:disabled{opacity:.55;cursor:default}',
      '.dshmc-primary{color:var(--dsw-alias-brand-primary-new-colorprimary-new-color);border-color:currentColor;font-weight:600}',
      '.dshmc-code{font:12px/1.6 ui-monospace,monospace;overflow-wrap:anywhere;user-select:text;max-width:100%}',
      '.dshmc-command{padding:10px 12px;border-radius:8px;background:var(--dsw-alias-bg-module-platform)}',
      '.dshmc-page a{color:var(--dsw-alias-brand-primary-new-colorprimary-new-color);text-decoration:underline}',
      '.dshmc-page .dshmc-error{color:var(--dsw-alias-state-error-primary)}',
      '@media(max-width:650px){.dshmc-page{padding-top:24px}.dshmc-card{padding:14px}}',
    ].join('\n');

    function PhoneIcon({ size = 18 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.65, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      },
      h('rect', { x: 6, y: 2.5, width: 12, height: 19, rx: 3 }),
      h('path', { d: 'M10 17.8h4M9.7 10l1.6 1.6L14.7 8' }));
    }

    function Button({ label, action, disabled, primary = false, expanded }) {
      return h('button', {
        type: 'button', onClick: action, disabled, 'aria-expanded': expanded,
        className: primary ? 'dshmc-button dshmc-primary' : 'dshmc-button',
      }, label);
    }

    async function request(action, signal) {
      const target = 'api/mobile-control.local';
      const response = await fetch(action ? target + '?action=' + action : target, {
        ...(action ? { method: 'POST', headers: { 'x-dsh-mobile-action': '1' } } : {}),
        signal, cache: 'no-store', credentials: 'same-origin',
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'request');
      return data;
    }

    function ConnectionPanel({ t }) {
      const [status, setStatus] = useState(null);
      const [pending, setPending] = useState(true);
      const [code, setCode] = useState('');
      const [directCode, setDirectCode] = useState('');
      const [error, setError] = useState('');
      const [notice, setNotice] = useState('');
      const lifetime = useRef(null);

      useEffect(() => {
        const controller = new AbortController();
        lifetime.current = controller;
        void update(null);
        return () => controller.abort();
      }, []);

      async function update(action) {
        const controller = lifetime.current;
        if (!controller || controller.signal.aborted) return;
        const { signal } = controller;
        if (action?.endsWith('rotate-pairing') && !window.confirm(t('confirmRotate'))) return;
        setPending(true);
        setError('');
        setNotice('');
        try {
          const result = await request(action, signal);
          if (signal.aborted) return;
          if (!action) {
            setStatus(result);
            if (!result.running) setCode('');
            if (!result.directAccess?.url) setDirectCode('');
          } else if (action === 'reveal') setCode(result.pairingCode);
          else if (action === 'direct-reveal') setDirectCode(result.pairingCode);
          else if (action?.endsWith('rotate-pairing')) {
            if (action === 'rotate-pairing') setCode('');
            else setDirectCode('');
            setNotice(t('pairingRotated'));
          }
          else {
            setStatus(old => ({ ...old, running: result.running, directAccess: result.directAccess }));
            if (!result.running) setCode('');
            if (!result.directAccess?.url) setDirectCode('');
          }
        } catch (failure) {
          const codes = ['port-in-use', 'inactive', 'desktop-only', 'service-error',
            'direct-unavailable', 'direct-certificate', 'direct-port-in-use', 'acl-unhardened'];
          if (!signal.aborted) setError(t('error.' + (codes.includes(failure.message) ? failure.message : 'request')));
        } finally {
          if (!signal.aborted) setPending(false);
        }
      }

      async function copy(value) {
        try {
          await navigator.clipboard.writeText(value);
          setNotice(t('copied'));
        } catch {
          setNotice(t('clipboard'));
        }
      }

      const row = (left, ...right) => h('div', { className: 'dshmc-row' }, left, ...right);
      const button = (key, action, extra) => h(Button, { label: t(key), action, ...extra });
      const preview = status?.localUrl;
      const command = preview ? '& "$env:ProgramFiles\\Tailscale\\tailscale.exe" serve --bg ' + preview : '';
      const tailnet = status?.privateAccess;
      const ipv6 = status?.directAccess;
      const directRunning = Boolean(ipv6?.url);
      const running = status?.running;
      return h('div', { className: 'dshmc-page' },
        h('style', null, styles),
        h('div', { className: 'dshmc-content' },
          h('header', null,
            h('h1', { className: 'dshmc-title' }, h(PhoneIcon, { size: 24 }), t('panel')),
            h('p', null, t('description'))),
          h('section', { className: 'dshmc-card', 'aria-label': t('service') },
            row(h('h2', null, t('service')),
              status ? h('span', { className: 'dshmc-pill', role: 'status' },
                h('span', { className: 'dshmc-dot', 'data-on': running }), t(running ? 'running' : 'stopped')) : null),
            h('p', null, status ? t('stopHint') : (pending ? t('loading') : '')),
            row(null, h('div', { className: 'dshmc-row' },
              button('refresh', () => update(null), { disabled: pending }),
              status && button(pending ? 'busy' : (running ? 'stop' : 'start'),
                () => update(running ? 'stop' : 'start'), { disabled: pending, primary: !running }))),
            error && h('p', { className: 'dshmc-error', role: 'alert' }, error)),
          status && h('section', { className: 'dshmc-card dshmc-deck', 'aria-label': t('connection') },
            h('h2', null, t('connection')),
            tailnet?.url
              ? row(h('span', null, t('tailnet.private')),
                h('code', { className: 'dshmc-code' }, tailnet.url),
                button('copy', () => copy(tailnet.url)))
              : h('p', null, t('tailnet.' + (tailnet?.state ?? 'unavailable'))),
            running && row(h('span', null, t('preview')),
              h('a', { href: preview, target: '_blank', rel: 'noreferrer' }, t('open'))),
            running && row(h('span', null, t('pairing')),
              code ? h('code', { className: 'dshmc-code' }, code) : null,
              h('div', { className: 'dshmc-row' },
                code && button('copy', () => copy(code)),
                button(code ? 'hide' : 'show', () => code ? setCode('') : update('reveal'), { disabled: pending, expanded: Boolean(code) }),
                button('rotatePairing', () => update('rotate-pairing'), { disabled: pending }))),
            tailnet?.url ? h('p', null, t('phoneHint'))
              : h('div', { className: 'dshmc-rule' },
                h('h2', null, t('setup')),
                h('p', null, t('setupText')),
                h('p', { className: 'dshmc-command' }, h('code', { className: 'dshmc-code' }, command)),
                button('copy', () => copy(command))),
            notice && h('p', { role: 'status' }, notice)),
          ipv6 && h('section', { className: 'dshmc-card dshmc-deck', 'aria-label': t('ipv6') },
            row(h('h2', null, t('ipv6')), button(directRunning ? 'ipv6Stop' : 'ipv6Start',
              () => update(directRunning ? 'direct-stop' : 'direct-start'),
              { disabled: pending || !running || (!directRunning && ipv6.state !== 'off') })),
            ipv6.state !== 'running' && h('p', { role: 'status' }, t('ipv6.' + ipv6.state)),
            directRunning && row(h('code', { className: 'dshmc-code' }, ipv6.url), button('copy', () => copy(ipv6.url))),
            directRunning && row(h('span', null, t('ipv6Code')),
              directCode ? h('code', { className: 'dshmc-code' }, directCode) : null,
              h('div', { className: 'dshmc-row' },
                directCode && button('copy', () => copy(directCode)),
                button(directCode ? 'hide' : 'show',
                  () => directCode ? setDirectCode('') : update('direct-reveal'),
                  { disabled: pending, expanded: Boolean(directCode) }),
                button('rotatePairing', () => update('direct-rotate-pairing'), { disabled: pending }))),
            h('p', null, t('ipv6Hint')))));
    }

    return {
      inject: ['slots', 'locale', 'remoteAccess'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(id, dictionaries), 'phone connection locale');
        const t = ctx.locale.bind(id);
        ctx.remoteAccess.whenAccess('settings/describe', () => [
          ctx.slots.inject('main', () => ctx.slots.register({
            name: 'main', key: id, locale: id,
          }, ConnectionPanel)),
          ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist', id, order: 15, label: () => t('panel'), locale: id,
          }, PhoneIcon)),
        ]);
      },
    };
  },
});
