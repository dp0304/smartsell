// E64: `smartsell-relay --request --hub <origin>` asks the hub for an Agent connection without any secret, waits until the
// owner approves it in the SmartSell web (the request shows a short code), and writes the token file (mode 600). The AI
// assistant runs this itself from the one sentence the owner gives it; the owner only presses 核准.
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Writable } from 'node:stream';
import { RelayError, validateHubOrigin } from './hub-connection.ts';

export interface ConnectRequestOptions {
  hub: string; name?: string; client?: string; tokenFile?: string; stdout: Writable;
  fetch?: typeof fetch; platform?: NodeJS.Platform; homeDir?: string;
  /** Poll interval and overall wait (tests shorten them). */
  intervalMs?: number; waitMs?: number;
  sleep?(ms: number): Promise<void>;
}

const CLIENTS = new Set(['codex', 'claude_code', 'other']);

export async function requestConnection(options: ConnectRequestOptions): Promise<{ tokenFile: string; hubOrigin: string }> {
  const hubOrigin = validateHubOrigin(options.hub);
  const fetcher = options.fetch ?? fetch;
  const sleep = options.sleep ?? (ms => new Promise(done => setTimeout(done, ms)));
  const client = options.client && CLIENTS.has(options.client) ? options.client : 'other';
  const label = (options.name ?? '').trim().slice(0, 80) || (client === 'codex' ? 'Codex' : client === 'claude_code' ? 'Claude Code' : 'AI 助手');
  const tokenFile = resolve(options.tokenFile ?? join(options.homeDir ?? homedir(), '.smartsell', 'token'));
  const out = (line: string) => options.stdout.write(`${line}\n`);
  const created = await fetcher(new URL('/api/v1/agent-connect-requests', hubOrigin), {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ client, label }),
  }).catch(() => { throw new RelayError(`Cannot reach the SmartSell hub at ${hubOrigin}.`, `連不上 SmartSell 中樞（${hubOrigin}）。請確認這台電腦已加入同一個 Tailscale。`); });
  const body = await created.json().catch(() => ({})) as { data?: { request_id: string; poll_secret: string; code: string; approve_url: string }; error?: { message?: string } };
  if (!created.ok || !body.data) throw new RelayError(`The hub refused the request: ${body.error?.message ?? created.status}`, `中樞拒絕了連線請求：${body.error?.message ?? created.status}`);
  const { request_id, poll_secret, code, approve_url } = body.data;
  out(`已送出連線請求「${label}」。請主人打開 ${approve_url}，在「開始設定 → 連接 AI 助手」或「Agent」頁核准代碼 ${code} 的請求。`);
  out(`Connection request sent. Ask the owner to approve code ${code} at ${approve_url}. Waiting…`);
  const deadline = Date.now() + (options.waitMs ?? 15 * 60_000);
  while (Date.now() < deadline) {
    await sleep(options.intervalMs ?? 3000);
    const polled = await fetcher(new URL(`/api/v1/agent-connect-requests/${request_id}`, hubOrigin), { headers: { 'x-poll-secret': poll_secret, accept: 'application/json' } })
      .catch(() => undefined);
    if (!polled) continue;
    if (polled.status === 404) throw new RelayError('The request expired or was removed.', '這個連線請求已過期或被移除，請重新執行一次。');
    const answer = await polled.json().catch(() => ({})) as { data?: { status: string; token?: string } };
    if (answer.data?.status === 'denied') throw new RelayError('The owner denied the connection.', '主人拒絕了這個連線。');
    if (answer.data?.status === 'approved' && answer.data.token) {
      await mkdir(dirname(tokenFile), { recursive: true, mode: 0o700 });
      await writeFile(tokenFile, `${answer.data.token}\n`, { mode: 0o600 });
      if ((options.platform ?? process.platform) !== 'win32') await chmod(tokenFile, 0o600);
      out(`已核准，權杖存在 ${tokenFile}（權限 600）。Approved; token saved to ${tokenFile}.`);
      return { tokenFile, hubOrigin };
    }
  }
  throw new RelayError('Nobody approved the request in time.', '15 分鐘內沒有人核准，請重新執行一次。');
}
