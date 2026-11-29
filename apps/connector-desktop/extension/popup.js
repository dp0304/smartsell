chrome.runtime.sendMessage({ type: 'status' }, status => {
  const state = document.getElementById('state');
  if (!status) { state.textContent = '無法讀取狀態。'; return; }
  if (status.connected) {
    state.className = 'ok';
    state.textContent = status.tabs ? `已連上這台電腦的 SmartSell Worker，正在操作 ${status.tabs} 個分頁。` : '已連上這台電腦的 SmartSell Worker。';
  } else {
    state.className = 'warn';
    state.textContent = /not found/i.test(status.error ?? '')
      ? '這台電腦還沒裝 SmartSell Worker，或 Worker 還沒在 Chrome 登記。請先安裝並開啟 Worker App。'
      : '連不上 SmartSell Worker。請確認 Worker App 正在執行；連上後會自動恢復。';
  }
  document.getElementById('files').hidden = status.file_access !== false;
  // E57: the machine proxy changes how this Chrome reaches X and TikTok (only those sites).
  const proxy = status.proxy;
  if (proxy?.configured) {
    const line = document.getElementById('proxy');
    line.hidden = false;
    line.textContent = proxy.level === 'controlled_by_this_extension'
      ? '代理：這台機器的 SmartSell 代理已套用，只有 X、TikTok 的網站經過它，其他網站照常直連。 / Proxy: only X and TikTok go through this machine\'s SmartSell proxy; other sites connect directly.'
      : '代理：Chrome 的代理設定由別的程式控制，SmartSell 的代理沒有生效。 / Proxy: Chrome\'s proxy is controlled elsewhere; SmartSell\'s proxy is not in effect.';
    document.getElementById('proxy-auth').hidden = !(proxy.auth && !proxy.auth_permission);
  }
  document.getElementById('keep').hidden = status.keep_session_permission !== true;
});

const PROXY_HOSTS = ['x.com', 'twitter.com', 'twimg.com', 't.co', 'tiktok.com', 'tiktokv.com', 'tiktokv.us', 'tiktokw.us', 'tiktokcdn.com', 'tiktokcdn-us.com',
  'tiktokcdn-eu.com', 'ttwstatic.com', 'byteoversea.com', 'ibytedtos.com', 'ibyteimg.com', 'muscdn.com'];
document.getElementById('allow-proxy').addEventListener('click', async () => {
  const granted = await chrome.permissions.request({ permissions: ['webRequest', 'webRequestAuthProvider'],
    origins: PROXY_HOSTS.flatMap(host => [`https://${host}/*`, `https://*.${host}/*`]) }).catch(() => false);
  if (granted) document.getElementById('proxy-auth').hidden = true;
});
document.getElementById('forget').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'forget-session-permission' }, () => { document.getElementById('keep').hidden = true; });
});
