import { useEffect, useState, type FormEvent } from 'react';
import { fill } from '../copy';
import { useView } from '../data/use-view';
import { Badge, WriteError, useHubWrite } from '../hub-parts';
import { useText } from '../parts';

/** E57: GET /hub/machines/:id/proxy (apps/server/src/modules/proxy/settings.ts proxyView). The password is never in it. */
export interface MachineProxyView {
  machine_id: string;
  settings: { enabled: boolean; scheme: 'http' | 'https' | 'socks5'; host: string; port: number; username: string | null; generation: number; updated_at: string | null };
  password: { set: boolean; pending: boolean; lost: boolean };
  status: { generation: number; applied: boolean; password_set: boolean; route: string | null; error: { code: string; message: string } | null; reported_at: string } | null;
  applied: boolean;
  test: { test_id: string; requested_at: string; pending: boolean;
    result: { at: string; results: { provider: 'x' | 'tiktok'; host: string; ok: boolean; code: string; message: string; ms: number }[] } | null } | null;
  worker: { connected: boolean; supports_proxy: boolean; browser_mode: 'own_chrome' | 'profiles' | null };
  platform_hosts: string[];
}

const copy = {
  title: ['代理（這台機器連不到 X、TikTok 時用）', 'Proxy (when this machine cannot reach X or TikTok)'],
  intro: ['有些網路連不到 X 或 TikTok，或公司規定要經過代理。這裡設定這台機器的一個代理：只有 X、TikTok 的網站經過它，其他網站與 SmartSell 和中樞之間的連線都照常直連。',
    'Some networks cannot reach X or TikTok, or must go through a company proxy. Set one proxy for this machine: only X and TikTok sites go through it; other sites and SmartSell\'s own connection to the hub stay direct.'],
  ownChrome: ['這台機器用你自己的 Chrome：開啟後，你自己的 Chrome 連到 X、TikTok（以及它們的圖片、影片網站）會改走這個代理。關閉後設定會從 Chrome 移除。',
    'This machine uses your own Chrome: when on, your own Chrome reaches X and TikTok (and their image and video hosts) through this proxy. Turning it off removes the setting from Chrome.'],
  profiles: ['這台機器為每個帳號開獨立的 Chrome：之後開啟的 SmartSell Chrome 會用這個代理；已經開著的在下次開啟時套用。',
    'This machine runs a separate Chrome per account: SmartSell Chromes started from now on use this proxy; one already open picks it up the next time it starts.'],
  notFor: ['這不是每個帳號一個 IP，也不會輪換 IP；它不會讓帳號看起來彼此無關。', 'This is not one IP per account and never rotates; it does not make accounts look unrelated.'],
  enabled: ['開啟這台機器的代理', 'Use a proxy on this machine'],
  scheme: ['類型', 'Type'], host: ['主機（例如 proxy.example.com 或 10.0.0.2）', 'Host (e.g. proxy.example.com or 10.0.0.2)'], port: ['連接埠', 'Port'],
  username: ['使用者名稱（選填）', 'Username (optional)'],
  password: ['密碼（選填；只存在那台機器，這裡看不到）', 'Password (optional; kept only on that machine, never shown here)'],
  passwordSet: ['那台機器已存有密碼。不改就留空。', 'That machine has a password stored. Leave empty to keep it.'],
  passwordPending: ['密碼正在送到那台機器（它上線後會收下並存起來）。', 'The password is on its way to that machine (it stores it when it is online).'],
  passwordLost: ['密碼沒有送到那台機器（中樞重新啟動過）。請再輸入一次並儲存。', 'The password did not reach that machine (the hub restarted). Type it again and save.'],
  clearPassword: ['清除那台機器上的代理密碼', 'Remove the proxy password from that machine'],
  save: ['儲存', 'Save'], test: ['測試連線', 'Test connection'], testing: ['測試中…', 'Testing…'],
  saved: ['已儲存。那台機器會在幾秒內套用。', 'Saved. That machine applies it within seconds.'],
  off: ['沒有開啟：這台機器直接連 X、TikTok。', 'Off: this machine reaches X and TikTok directly.'],
  on: ['已開啟：{scheme} {host}:{port}', 'On: {scheme} {host}:{port}'],
  applied: ['已套用', 'Applied'], notApplied: ['還沒套用', 'Not applied yet'],
  offline: ['那台機器現在離線，上線後會套用。', 'That machine is offline; it applies the setting when it comes back.'],
  unsupported: ['那台機器的 SmartSell Worker 還不支援代理，請更新 Worker。', 'That machine\'s SmartSell Worker does not support the proxy yet; update it.'],
  hosts: ['經過代理的網站（與它們的子網域）', 'Sites that go through the proxy (and their subdomains)'],
} as const;

/** The web's own words for 「測試連線」's codes ({host}, {proxy} filled in); the machine's own sentence is shown under it. */
const testText: Record<string, readonly [string, string]> = {
  ok: ['透過代理連得到 {host}。', '{host} is reachable through the proxy.'],
  proxy_unreachable: ['連不到代理伺服器 {proxy}。請確認位址、連接埠，以及那台機器連得到它。', 'Cannot reach the proxy {proxy}. Check the address and port, and that the machine can reach it.'],
  proxy_auth_failed: ['代理伺服器拒絕了使用者名稱或密碼。請重新輸入並儲存。', 'The proxy refused the username or password. Type them again and save.'],
  proxy_auth_required: ['代理伺服器要求使用者名稱與密碼。請填好並儲存。', 'The proxy asks for a username and password. Fill them in and save.'],
  proxy_refused: ['代理伺服器連不到 {host}。代理可能擋了這個網站，請洽代理的管理者。', 'The proxy cannot reach {host}; it may block the site. Ask whoever runs the proxy.'],
  tls_failed: ['透過代理連到 {host} 時憑證不受信任。公司的代理可能在檢查加密流量；SmartSell 不會略過憑證檢查，請洽代理的管理者。',
    'The certificate for {host} through the proxy is not trusted. A company proxy may inspect encrypted traffic; SmartSell never skips certificate checks. Ask whoever runs the proxy.'],
  timeout: ['透過代理連到 {host} 逾時。請確認代理正常運作，稍後再試。', 'Reaching {host} through the proxy timed out. Check the proxy works and try again.'],
};

export function MachineProxySection({ machineId }: { machineId: string }) {
  const { l } = useText();
  const write = useHubWrite();
  const [testId, setTestId] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const read = useView<MachineProxyView>(`/hub/machines/${encodeURIComponent(machineId)}/proxy`, {}, { refetchInterval: testId ? 2000 : 30_000 });
  const value = read.value?.machine_id === machineId ? read.value : undefined;
  const answered = !!testId && value?.test?.test_id === testId && (value.test.result !== null || !value.test.pending);
  useEffect(() => { if (answered) setTestId(null); }, [answered]);
  if (!value) return read.error ? <WriteError error={read.error} /> : <p className="muted">…</p>;
  const testing = !!testId && !answered;
  return <ProxyForm key={value.settings.generation} value={value} testing={testing} onTest={setTestId} saved={saved} setSaved={setSaved} write={write} l={l} />;
}

function ProxyForm({ value, testing, onTest, saved, setSaved, write, l }: { value: MachineProxyView; testing: boolean; onTest(id: string): void;
  saved: boolean; setSaved(on: boolean): void; write: ReturnType<typeof useHubWrite>; l: ReturnType<typeof useText>['l'] }) {
  const s = value.settings;
  const [enabled, setEnabled] = useState(s.enabled);
  const [scheme, setScheme] = useState(s.scheme);
  const [host, setHost] = useState(s.host);
  const [port, setPort] = useState(s.port ? String(s.port) : '');
  const [username, setUsername] = useState(s.username ?? '');
  const [password, setPassword] = useState('');
  const [clear, setClear] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>();
  const path = `/hub/machines/${encodeURIComponent(value.machine_id)}/proxy`;
  async function save(event: FormEvent) {
    event.preventDefault();
    setPending(true); setError(undefined); setSaved(false);
    try {
      await write('PUT', path, { enabled, scheme, host: host.trim(), port: port ? Number(port) : 0, username: username.trim() || null,
        ...(clear ? { password: null } : password ? { password } : {}) });
      setPassword(''); setSaved(true);
    } catch (failure) { setError(failure); } finally { setPending(false); }
  }
  async function test() {
    setError(undefined);
    try { const { data } = await write<{ test_id: string }>('POST', `${path}/test`, {}); onTest(data.test_id); } catch (failure) { setError(failure); }
  }
  const result = value.test?.result;
  const proxy = `${s.host}:${s.port}`;
  return <form className="hub-panel" onSubmit={event => void save(event)} aria-label={l(copy.title)}>
    <p className="muted">{l(copy.intro)}</p>
    {value.worker.browser_mode && <p className="muted">{l(value.worker.browser_mode === 'own_chrome' ? copy.ownChrome : copy.profiles)}</p>}
    <p className="muted">{l(copy.notFor)}</p>
    <p>{s.enabled ? fill(l(copy.on), { scheme: s.scheme.toUpperCase(), host: s.host, port: String(s.port) }) : l(copy.off)}{' '}
      {s.enabled && <Badge tone={value.applied ? 'good' : 'warning'}>{l(value.applied ? copy.applied : copy.notApplied)}</Badge>}</p>
    {s.enabled && value.status?.error && <p className="vs-notice warning" role="status">{value.status.error.message}</p>}
    {!value.worker.connected && <p className="muted">{l(copy.offline)}</p>}
    {value.worker.connected && !value.worker.supports_proxy && <p className="muted">{l(copy.unsupported)}</p>}
    <label className="hub-check"><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} /> {l(copy.enabled)}</label>
    {enabled && <>
      <label className="hub-field">{l(copy.scheme)}<select value={scheme} onChange={event => setScheme(event.target.value as typeof scheme)}>
        <option value="http">HTTP</option><option value="https">HTTPS</option><option value="socks5">SOCKS5</option></select></label>
      <label className="hub-field">{l(copy.host)}<input value={host} onChange={event => setHost(event.target.value)} spellCheck={false} autoComplete="off" /></label>
      <label className="hub-field">{l(copy.port)}<input type="number" min={1} max={65535} value={port} onChange={event => setPort(event.target.value)} /></label>
      <label className="hub-field">{l(copy.username)}<input value={username} onChange={event => setUsername(event.target.value)} spellCheck={false} autoComplete="off" /></label>
      <label className="hub-field">{l(copy.password)}<input type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete="new-password" /></label>
      {value.password.set && !value.password.pending && <small className="muted">{l(copy.passwordSet)}</small>}
      {value.password.pending && <small className="muted">{l(copy.passwordPending)}</small>}
      {value.password.lost && <p className="vs-notice warning" role="status">{l(copy.passwordLost)}</p>}
      {(value.password.set || value.password.pending) && <label className="hub-check"><input type="checkbox" checked={clear} onChange={event => setClear(event.target.checked)} /> {l(copy.clearPassword)}</label>}
      <details><summary className="muted">{l(copy.hosts)}</summary><p className="muted hub-small">{value.platform_hosts.join('、')}</p></details>
    </>}
    <div className="vs-actions">
      <button className="vs-btn primary" type="submit" disabled={pending}>{l(copy.save)}</button>
      {s.enabled && <button className="vs-btn" type="button" disabled={testing} onClick={() => void test()}>{l(testing ? copy.testing : copy.test)}</button>}
    </div>
    {saved && <p className="vs-notice good" role="status">{l(copy.saved)}</p>}
    {result && <ul className="hub-warnings">{result.results.map(item => <li key={item.provider}>
      <Badge tone={item.ok ? 'good' : 'warning'}>{item.provider === 'x' ? 'X' : 'TikTok'}</Badge>{' '}
      {fill(l(testText[item.code] ?? [item.message, item.message]), { host: item.host, proxy })}
      {!item.ok && <><br /><small className="muted">{item.message}</small></>}</li>)}</ul>}
    <WriteError error={error} />
  </form>;
}

export const machineProxyTitle = copy.title;
