import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ViewLang } from '@smartsell/ui';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { viewKey } from '../data/keys';
import type { MachineProxyView } from './MachineProxy';
import type { SessionTransferView } from './SessionTransfer';

/** E57 on the web: the machine page's proxy section (write-only password) and the account page's 「從另一台機器複製登入」. */

registerHooks({ load: (url, context, next) => url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context) });
const globals = globalThis as unknown as { localStorage?: unknown; document?: unknown; window?: unknown };
const storage = new Map<string, string>();
globals.localStorage ??= { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) };
globals.document ??= { documentElement: {} };
globals.window ??= { location: { origin: 'https://hub.example.ts.net', pathname: '/app/w1', search: '', hash: '' } };

const ws = 'w1';
async function render(node: () => Promise<ReactNode>, reads: [string, Record<string, string>, unknown][], lang: 'zh' | 'en' = 'zh') {
  const { useCopy } = await import('../../i18n');
  const { ViewContext } = await import('../data/use-view');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  for (const [path, query, data] of reads) client.setQueryData(viewKey(ws, path, query), { data });
  const workspace = { id: ws, name: 'MakeMyLure', role: 'owner' };
  const session = { user: { id: 'owner-1', name: 'Owner' }, workspaces: [workspace], csrf_token: 'csrf' };
  function Localized({ children }: { children: ReactNode }) { useCopy().setLanguage(lang === 'en' ? 'en' : 'zh-Hant'); return <>{children}</>; }
  const element = await node();
  return renderToStaticMarkup(<QueryClientProvider client={client}><MemoryRouter><ViewLang lang={lang}>
    <ViewContext.Provider value={{ ws, base: `/app/${ws}`, session, workspace } as never}><Localized>{element}</Localized></ViewContext.Provider></ViewLang></MemoryRouter></QueryClientProvider>);
}
const visible = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const proxy = (over: Partial<MachineProxyView> = {}): MachineProxyView => ({
  machine_id: 'm-1', settings: { enabled: true, scheme: 'http', host: 'proxy.corp.example', port: 3128, username: 'ann', generation: 2, updated_at: '2026-11-29T01:00:00Z' },
  password: { set: true, pending: false, lost: false },
  status: { generation: 2, applied: true, password_set: true, route: 'pac_auth_provider', error: null, reported_at: '2026-11-29T01:00:05Z' }, applied: true,
  test: { test_id: 't-1', requested_at: '2026-11-29T01:01:00Z', pending: false, result: { at: '2026-11-29T01:01:02Z', results: [
    { provider: 'x', host: 'x.com', ok: true, code: 'ok', message: '透過代理連得到 x.com（HTTP 200）。', ms: 120 },
    { provider: 'tiktok', host: 'www.tiktok.com', ok: false, code: 'proxy_refused', message: '代理伺服器連不到 www.tiktok.com（HTTP 403）。', ms: 80 }] } },
  worker: { connected: true, supports_proxy: true, browser_mode: 'own_chrome' }, platform_hosts: ['x.com', 'twimg.com', 'tiktok.com'], ...over,
});
const proxySection = async () => { const { MachineProxySection } = await import('./MachineProxy'); return <MachineProxySection machineId="m-1" />; };

test('proxy: what is set and applied, that it changes how the owner\'s own Chrome reaches X and TikTok, the test result per platform', async () => {
  const text = visible(await render(proxySection, [['/hub/machines/m-1/proxy', {}, proxy()]]));
  for (const part of ['已開啟：HTTP proxy.corp.example:3128', '已套用', '你自己的 Chrome 連到 X、TikTok', '關閉後設定會從 Chrome 移除', '那台機器已存有密碼。不改就留空。',
    '不會讓帳號看起來彼此無關', '透過代理連得到 x.com。', '代理伺服器連不到 www.tiktok.com。代理可能擋了這個網站', 'SmartSell 和中樞之間的連線']) {
    assert.ok(text.includes(part), part);
  }
  const html = await render(proxySection, [['/hub/machines/m-1/proxy', {}, proxy()]]);
  assert.match(html, /<input type="password"[^>]* value=""\/>/, 'the password field is always empty: the web never has it');
});

test('proxy: a password the hub lost asks to type it again; dedicated profiles say when it applies; English copy', async () => {
  const lost = visible(await render(proxySection, [['/hub/machines/m-1/proxy', {}, proxy({ password: { set: false, pending: false, lost: true },
    worker: { connected: true, supports_proxy: true, browser_mode: 'profiles' } })]]));
  assert.ok(lost.includes('密碼沒有送到那台機器（中樞重新啟動過）。請再輸入一次並儲存。'));
  assert.ok(lost.includes('已經開著的在下次開啟時套用'));
  const en = visible(await render(proxySection, [['/hub/machines/m-1/proxy', {}, proxy()]], 'en'));
  assert.ok(en.includes('your own Chrome reaches X and TikTok'), en.slice(0, 400));
});

const machines = [
  { machine_id: 'm-1', name: 'Mac-B', online: true }, { machine_id: 'm-2', name: 'Win-A', online: true }, { machine_id: 'm-3', name: 'Win-C', online: false },
];
const transfer = (over: Partial<SessionTransferView>): SessionTransferView => ({
  transfer_id: 'tr-1', status: 'completed', waiting: null, channel: { id: 'c-1', provider: 'x', handle: 'lurelab_x' }, source: { id: 'm-2', name: 'Win-A' },
  target: { id: 'm-1', name: 'Mac-B' }, domains: ['x.com', 'twitter.com'], created_at: '2026-11-29T01:00:00Z', expires_at: '2026-11-29T01:10:00Z', finished_at: null,
  cookies: 12, error: null, check: null, message: ['完成：Mac-B 已用這個登入連上 X @lurelab_x。', 'Done.'], ...over,
});
const transferSection = async () => { const { SessionTransferSection } = await import('./SessionTransfer');
  return <SessionTransferSection channelId="c-1" provider="x" machine={{ id: 'm-1', name: 'Mac-B' }} />; };

test('copy a sign-in: only other online machines are offered; the copy says which domains, that the hub cannot read it, and that X may ask to verify', async () => {
  const html = await render(transferSection, [['/views/machines', {}, machines], ['/hub/session-transfers', { channel_id: 'c-1' }, [transfer({})]]]);
  const text = visible(html);
  assert.match(html, /<option value="m-2"[^>]*>Win-A<\/option>/);
  assert.doesNotMatch(html, /<option value="m-1">/, 'not the target itself');
  assert.doesNotMatch(html, /Win-C/, 'not an offline machine');
  for (const part of ['複製到 Mac-B', 'x.com、twitter.com', '中樞只轉交看不懂的密文', '10 分鐘內沒完成就失效', 'X 可能會發現登入換到另一台裝置', 'AI 助手不能使用',
    '最近的複製', 'Win-A → Mac-B', '12 個 Cookie']) {
    assert.ok(text.includes(part), part);
  }
});

test('copy a sign-in: a live transfer shows where the owner must act and can be cancelled before the target stores it', async () => {
  const live = transfer({ status: 'awaiting_source', waiting: 'source_chrome', message: ['請到 Win-A 的 Chrome，在 SmartSell 開的分頁按「從這個 Chrome 複製」。', 'On Win-A…'] });
  const html = await render(transferSection, [['/views/machines', {}, machines], ['/hub/session-transfers', { channel_id: 'c-1' }, [live]]]);
  const text = visible(html);
  assert.ok(text.includes('等待你在來源機器確認'));
  assert.ok(text.includes('在 SmartSell 開的分頁按「從這個 Chrome 複製」'));
  assert.match(html, />取消<\/button>/);
  assert.doesNotMatch(html, /複製到 Mac-B<\/button>/, 'no second transfer while one is live');
  const verifying = await render(transferSection, [['/views/machines', {}, machines], ['/hub/session-transfers', { channel_id: 'c-1' }, [transfer({ status: 'verifying' })]]]);
  assert.doesNotMatch(verifying, />取消<\/button>/, 'once stored it cannot be cancelled');
});
