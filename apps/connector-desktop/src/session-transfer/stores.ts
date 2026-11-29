// E57 session transfer: reading and writing the platform's cookies in whichever browser this machine uses.
// - Own Chrome: the SmartSell extension's chrome.cookies, with the "cookies" permission and only the platform's host
//   permissions requested at the moment of use (the owner presses a button on the extension's own page; Chrome may ask
//   again). The export side drops the permission right after reading.
// - Dedicated profile: CDP Storage.getCookies / Storage.setCookies on that profile's Chrome, holding the profile like a
//   driver does.
import { cookieDomainAllowed, sessionHostPatterns, type SessionTransferTask, type TransferCookie } from '../runtime/contracts.ts';
import type { BridgeBrowser, BrowserBridge } from '../browser-bridge/bridge.ts';
import { browserFor, type BrowserBindings } from '../browser-bridge/launcher.ts';
import { ProfileError, type Profiles } from '../runtime/profiles.ts';
import { fromCdpCookie, fromChromeCookie, toCdpCookieParam, toChromeSet, type CdpCookie, type ChromeCookie } from './cookies.ts';

/** A failure the owner sees on the web (transfer/model.ts FAILURES) and that ends the transfer. */
export class TransferFailure extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'TransferFailure'; }
}

export interface CookieStore {
  /** Reads this platform's cookies (only the allowlisted domains). `waiting` tells the hub the owner must act in Chrome. */
  read(task: SessionTransferTask, signal: AbortSignal, waiting: () => Promise<void>): Promise<TransferCookie[]>;
  /** Makes sure the cookies can be written (own Chrome: the permission, which may need the owner on this machine). */
  prepare(task: SessionTransferTask, signal: AbortSignal, waiting: () => Promise<void>): Promise<void>;
  write(task: SessionTransferTask, cookies: TransferCookie[], signal: AbortSignal): Promise<number>;
}

const remaining = (task: SessionTransferTask) => Math.max(5_000, Date.parse(task.expires_at) - Date.now());
const chromeFailure = (error: unknown): TransferFailure => {
  const message = error instanceof Error ? error.message : String(error);
  // Chrome still runs the extension from before this Worker version until it is reloaded.
  if (/Unknown operation/i.test(message)) return new TransferFailure('EXTENSION_OUTDATED', 'SmartSell 擴充功能是舊版。請到 chrome://extensions 按 SmartSell Worker 的重新載入。');
  if (/PERMISSION_DENIED|denied|closed/i.test(message)) return new TransferFailure('PERMISSION_DENIED', 'Chrome 的權限要求被拒絕，或 SmartSell 開的分頁被關掉了。');
  if (error instanceof ProfileError && error.ownChrome === 'extension_ambiguous') return new TransferFailure('CHROME_PROFILE_AMBIGUOUS', '有多個 Chrome 設定檔連上 SmartSell，還沒為這個帳號選設定檔。');
  if (error instanceof ProfileError && error.code === 'profile_in_use') return new TransferFailure('PROFILE_IN_USE', error.message);
  if (error instanceof ProfileError) return new TransferFailure('CHROME_NOT_CONNECTED', '這台機器的 Chrome 沒有連上 SmartSell。');
  if (/disconnect|中斷|not connected/i.test(message)) return new TransferFailure('CHROME_NOT_CONNECTED', '這台機器的 Chrome 沒有連上 SmartSell。');
  return new TransferFailure('IMPORT_FAILED', message.slice(0, 300));
};

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal, onAbort: () => void): Promise<T> {
  if (signal.aborted) { onAbort(); return Promise.reject(signal.reason); }
  return new Promise<T>((resolve, reject) => {
    const abort = () => { onAbort(); reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
    promise.then(value => { signal.removeEventListener('abort', abort); resolve(value); }, error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}

export class OwnChromeCookies implements CookieStore {
  constructor(private readonly options: { bridge: Pick<BrowserBridge, 'browser' | 'browsers' | 'waitForBrowser' | 'onChange'>; bindings: BrowserBindings; sleep(ms: number): Promise<void> }) {}

  /** The page in every connected Chrome profile asks the owner; the first profile where the owner approves is read. */
  async read(task: SessionTransferTask, signal: AbortSignal, waiting: () => Promise<void>) {
    const browsers = this.options.bridge.browsers();
    if (!browsers.length) throw new TransferFailure('CHROME_NOT_CONNECTED', '這台機器的 Chrome 沒有連上 SmartSell（Chrome 或擴充功能沒開）。');
    await waiting();
    const args = { transfer_id: task.transfer_id, provider: task.provider, handle: task.handle, target: task.target.name, domains: task.domains,
      origins: sessionHostPatterns(task.provider) };
    const cancelAll = () => { for (const browser of browsers) void browser.request('session.cancel', { transfer_id: task.transfer_id }).catch(() => {}); };
    let result: { cookies: ChromeCookie[] };
    try {
      result = await untilAborted(Promise.any(browsers.map(browser => browser.request<{ cookies: ChromeCookie[] }>('session.export', args, remaining(task)))), signal, cancelAll);
    } catch (error) {
      if (signal.aborted) throw error;
      cancelAll();
      throw chromeFailure(error instanceof AggregateError ? error.errors[0] : error);
    }
    cancelAll();
    return (result.cookies ?? []).map(fromChromeCookie).filter((cookie): cookie is TransferCookie => cookie !== null);
  }

  async #browser(task: SessionTransferTask): Promise<BridgeBrowser> {
    try {
      return await browserFor({ bridge: this.options.bridge, bindings: this.options.bindings, allowUrl: () => false, sleep: this.options.sleep, connectWaitMs: 20_000 }, task.profile_key);
    } catch (error) { throw chromeFailure(error); }
  }

  async prepare(task: SessionTransferTask, signal: AbortSignal, waiting: () => Promise<void>) {
    const browser = await this.#browser(task);
    const origins = sessionHostPatterns(task.provider);
    const { granted } = await browser.request<{ granted: boolean }>('session.permission', { origins }).catch(error => { throw chromeFailure(error); });
    if (granted) return;
    await waiting();
    const args = { transfer_id: task.transfer_id, provider: task.provider, handle: task.handle, source: task.source.name, origins };
    try {
      await untilAborted(browser.request('session.import.prepare', args, remaining(task)), signal,
        () => void browser.request('session.cancel', { transfer_id: task.transfer_id }).catch(() => {}));
    } catch (error) { if (signal.aborted) throw error; throw chromeFailure(error); }
  }

  async write(task: SessionTransferTask, cookies: TransferCookie[]) {
    const browser = await this.#browser(task);
    try {
      const { written } = await browser.request<{ written: number }>('session.import',
        { transfer_id: task.transfer_id, provider: task.provider, origins: sessionHostPatterns(task.provider), cookies: cookies.map(toChromeSet) }, 30_000);
      return written;
    } catch (error) { throw chromeFailure(error); }
  }
}

export class ProfileCookies implements CookieStore {
  constructor(private readonly profiles: Pick<Profiles, 'withBrowserPipe' | 'exists'>) {}

  async read(task: SessionTransferTask, signal: AbortSignal) {
    if (!this.profiles.exists(task.profile_key)) throw new TransferFailure('SOURCE_PROFILE_MISSING', '這台機器沒有這個帳號的 SmartSell Chrome 設定檔。');
    try {
      return await this.profiles.withBrowserPipe(task.profile_key, async pipe => {
        // CDP has no domain filter here: everything else is dropped at once and never leaves this function.
        const { cookies } = await pipe.send<{ cookies: CdpCookie[] }>('Storage.getCookies', {}, undefined, 15_000);
        return cookies.filter(cookie => cookieDomainAllowed(task.provider, cookie.domain)).map(fromCdpCookie)
          .filter((cookie): cookie is TransferCookie => cookie !== null);
      }, signal);
    } catch (error) { if (signal.aborted) throw error; throw chromeFailure(error); }
  }

  async prepare() { /* A dedicated profile's cookie store needs no permission. */ }

  async write(task: SessionTransferTask, cookies: TransferCookie[], signal: AbortSignal) {
    try {
      return await this.profiles.withBrowserPipe(task.profile_key, async pipe => {
        await pipe.send('Storage.setCookies', { cookies: cookies.map(toCdpCookieParam) }, undefined, 15_000);
        return cookies.length;
      }, signal);
    } catch (error) { if (signal.aborted) throw error; throw chromeFailure(error); }
  }
}
