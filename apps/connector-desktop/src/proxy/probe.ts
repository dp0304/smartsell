// E57 machine proxy, 「測試連線」: can this machine reach each platform through its proxy? A tunnel through the proxy, a TLS
// handshake that verifies the platform's certificate (never skipped), and one HEAD request; any HTTP answer means the
// platform is reachable. The request names itself honestly (User-Agent: SmartSell-Worker proxy check).
import { connect as tlsConnect } from 'node:tls';
import type { Socket } from 'node:net';
import type { DriverProvider, ProxyErrorCode, ProxyTestResult } from '../runtime/contracts.ts';
import { openTunnel, ProxyError, trustedCAs, type Upstream } from './tunnel.ts';

export interface ProbeTarget { provider: DriverProvider; host: string; port: number }
export const PROBE_TARGETS: readonly ProbeTarget[] = [{ provider: 'x', host: 'x.com', port: 443 }, { provider: 'tiktok', host: 'www.tiktok.com', port: 443 }];

/** zh-Hant: what happened and what to do (the web shows its own bilingual copy for the code). */
export function probeMessage(code: ProxyErrorCode | 'ok', host: string, upstream: Pick<Upstream, 'host' | 'port'>, detail: string | null) {
  const proxy = `${upstream.host}:${upstream.port}`;
  switch (code) {
    case 'ok': return `透過代理連得到 ${host}${detail ? `（HTTP ${detail}）` : ''}。`;
    case 'proxy_unreachable': return `連不到代理伺服器 ${proxy}${detail ? `（${detail}）` : ''}。請確認位址、連接埠，以及這台電腦連得到它。`;
    case 'proxy_auth_failed': return `代理伺服器 ${proxy} 拒絕了使用者名稱或密碼。請重新輸入代理的帳號密碼。`;
    case 'proxy_auth_required': return `代理伺服器 ${proxy} 要求使用者名稱與密碼，但這台機器還沒有設定。`;
    case 'proxy_refused': return `代理伺服器連不到 ${host}${detail ? `（${detail}）` : ''}。代理可能擋了這個網站，請洽代理的管理者。`;
    case 'tls_failed': return `透過代理連到 ${host} 時，加密連線的憑證不受這台電腦信任${detail ? `（${detail}）` : ''}。公司的代理可能在檢查加密流量；SmartSell 不會略過憑證檢查，請洽代理的管理者。`;
    case 'timeout': return `透過代理連到 ${host} 逾時。請確認代理正常運作，稍後再試。`;
    default: return `透過代理連到 ${host} 失敗${detail ? `（${detail}）` : ''}。`;
  }
}

async function headOverTls(socket: Socket, host: string, timeoutMs: number, version: string, tls: { ca?: string[] } = {}) {
  return await new Promise<number>((resolve, reject) => {
    const secure = tlsConnect({ socket, servername: host, ca: tls.ca ?? trustedCAs(), ALPNProtocols: ['http/1.1'] });
    const timer = setTimeout(() => { secure.destroy(); reject(new ProxyError('timeout', `${host} did not answer in time`)); }, timeoutMs);
    timer.unref?.();
    let head = '';
    secure.once('secureConnect', () => {
      secure.write(`HEAD / HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: SmartSell-Worker/${version} (proxy check)\r\nAccept: */*\r\nConnection: close\r\n\r\n`);
    });
    secure.on('data', (chunk: Buffer) => {
      head += chunk.toString('latin1');
      const status = /^HTTP\/[\d.]+ (\d{3})/.exec(head);
      if (status) { clearTimeout(timer); secure.destroy(); resolve(Number(status[1])); }
      else if (head.length > 4096) { clearTimeout(timer); secure.destroy(); reject(new ProxyError('proxy_refused', `${host} sent no HTTP answer`)); }
    });
    secure.once('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      secure.destroy();
      const code = String(error.code ?? error.message);
      reject(/CERT|certificate|self.signed|UNABLE_TO|ALTNAME/i.test(code) ? new ProxyError('tls_failed', `Untrusted certificate for ${host}`, code)
        : new ProxyError('proxy_refused', `The connection to ${host} through the proxy failed`, code));
    });
    secure.once('end', () => { clearTimeout(timer); reject(new ProxyError('proxy_refused', `${host} closed the connection`)); });
  });
}

export interface ProbeOptions {
  targets?: readonly ProbeTarget[]; timeoutMs?: number; version?: string; now?(): number;
  /** Test seam: extra trusted CAs for a local TLS fixture. */
  ca?: string[];
}

export async function probeProxy(upstream: Upstream, testId: string, generation: number, options: ProbeOptions = {}): Promise<ProxyTestResult> {
  const now = options.now ?? Date.now;
  const results: ProxyTestResult['results'] = [];
  for (const target of options.targets ?? PROBE_TARGETS) {
    const started = now();
    try {
      const socket = await openTunnel(upstream, target.host, target.port, { timeoutMs: options.timeoutMs ?? 15_000 });
      const status = await headOverTls(socket, target.host, options.timeoutMs ?? 15_000, options.version ?? '0', { ca: options.ca });
      results.push({ provider: target.provider, host: target.host, ok: true, code: 'ok', message: probeMessage('ok', target.host, upstream, String(status)), ms: now() - started });
    } catch (error) {
      const failure = error instanceof ProxyError ? error : new ProxyError('proxy_unreachable', String(error));
      results.push({ provider: target.provider, host: target.host, ok: false, code: failure.code, message: probeMessage(failure.code, target.host, upstream, failure.detail), ms: now() - started });
    }
  }
  return { test_id: testId, at: new Date(now()).toISOString(), generation, results };
}
