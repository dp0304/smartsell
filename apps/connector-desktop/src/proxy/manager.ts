// E57 machine proxy on the Worker: applies the hub's settings to the browser this machine posts with, keeps the password in
// the vault, runs 「測試連線」 and reports — never the password. The Worker's own connection to the hub never uses the proxy:
// nothing here touches Node's networking or environment; only Chrome's platform hosts are routed.
//
// - Own Chrome: the extension sets a PAC with chrome.proxy (platform hosts → proxy, everything else DIRECT) and answers the
//   proxy's 407 with webRequestAuthProvider; turning the proxy off clears the setting.
// - Dedicated profiles: each Chrome SmartSell launches gets --proxy-pac-url with the same PAC (a running one keeps its flags
//   until it next starts; profiles close after 10 idle minutes).
// - A password Chrome cannot use itself (SOCKS5, or any proxy password in a dedicated profile) goes through the local
//   forwarder (forwarder.ts).
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { MACHINE_PROXY_OFF, PROXY_PLATFORM_HOSTS, type MachineProxyReport, type MachineProxySettings, type MachineProxyStatus, type MachineProxyTask,
  type ProxyTestResult } from '../runtime/contracts.ts';
import type { BrowserBridge } from '../browser-bridge/bridge.ts';
import { LocalForwarder } from './forwarder.ts';
import { chromeProxyArgs, proxyPlan, type ProxyPlan } from './pac.ts';
import { probeProxy, type ProbeTarget } from './probe.ts';
import type { SecretStore } from './secrets.ts';
import type { Upstream } from './tunnel.ts';

export interface ProxyManagerOptions {
  mode: 'own_chrome' | 'profiles';
  hub: { machineProxyReport?(body: MachineProxyReport): Promise<unknown> };
  secrets: SecretStore;
  bridge?: Pick<BrowserBridge, 'browsers' | 'onChange'>;
  /** Hosts the PAC routes (the platform hosts; test mode adds fixture hosts). */
  hosts?: readonly string[];
  /** Ports the local forwarder accepts (443; fixture ports in test mode). */
  forwarderPorts?: readonly number[];
  probeTargets?: readonly ProbeTarget[];
  probeCa?: string[];
  /** The last settings from the hub (no password), so a Chrome launched before the first poll answers already uses the proxy. */
  cacheFile?: string;
  version?: string;
  log?(message: string, detail?: object): void;
  onChange?(): void;
}

export type LocalProxyInput = Pick<MachineProxySettings, 'enabled' | 'scheme' | 'host' | 'port' | 'username'> & { password?: string | null };

export class ProxyManager {
  #settings: MachineProxySettings = MACHINE_PROXY_OFF;
  #plan: ProxyPlan | null = null;
  #status: Omit<MachineProxyStatus, 'reported_at'> | null = null;
  #forwarder?: LocalForwarder;
  #lastTest: string | null = null;
  #lastResult: ProxyTestResult | null = null;
  #queue: Promise<void> = Promise.resolve();
  #unsubscribe?: () => void;
  constructor(private readonly options: ProxyManagerOptions) {
    this.#unsubscribe = options.bridge?.onChange(() => { void this.#serial(() => this.#apply()).then(() => this.#report({})); });
    const cached = this.#readCache();
    if (cached) { this.#settings = cached; void this.#serial(() => this.#apply()); }
  }

  #readCache(): MachineProxySettings | null {
    if (!this.options.cacheFile) return null;
    try {
      const value = JSON.parse(readFileSync(this.options.cacheFile, 'utf8')) as MachineProxySettings;
      return value && typeof value.generation === 'number' && typeof value.enabled === 'boolean' ? { ...MACHINE_PROXY_OFF, ...value } : null;
    } catch { return null; }
  }

  #writeCache(settings: MachineProxySettings) {
    if (!this.options.cacheFile) return;
    try {
      const temp = `${this.options.cacheFile}.part`;
      writeFileSync(temp, `${JSON.stringify(settings)}\n`, { mode: 0o600 });
      renameSync(temp, this.options.cacheFile);
    } catch (error) { this.options.log?.('proxy settings not cached', { error: String(error) }); }
  }

  get settings() { return this.#settings; }
  get status() { return this.#status; }
  get lastTest() { return this.#lastResult; }
  get hosts() { return this.options.hosts ?? PROXY_PLATFORM_HOSTS; }

  #serial(run: () => Promise<void>) {
    const next = this.#queue.then(run, run);
    this.#queue = next.catch(error => this.options.log?.('proxy update failed', { error: String(error) }));
    return this.#queue;
  }

  /** Launch flags for a dedicated profile's Chrome (empty in own-Chrome mode and when off). */
  chromeArgs() { return this.options.mode === 'profiles' && this.#settings.enabled && this.#plan ? chromeProxyArgs(this.#plan, this.hosts) : []; }

  #upstream(): Upstream | null {
    const settings = this.#settings;
    if (!settings.enabled) return null;
    return { scheme: settings.scheme, host: settings.host, port: settings.port, username: settings.username, password: this.options.secrets.get()?.value ?? null };
  }

  /** The hub's poll answer. */
  update(task: MachineProxyTask) {
    return this.#serial(async () => {
      let ack: number | undefined;
      if (task.password) {
        this.options.secrets.set(task.password.value, task.password.generation);
        ack = task.password.generation;
      }
      const changed = task.settings.generation !== this.#settings.generation || ack !== undefined || this.#status === null;
      if (task.settings.generation !== this.#settings.generation) this.#writeCache(task.settings);
      this.#settings = task.settings;
      if (changed) await this.#apply();
      if (changed) await this.#report(ack !== undefined ? { password_ack: ack } : {});
      if (task.test && task.test.test_id !== this.#lastTest) {
        this.#lastTest = task.test.test_id;
        const result = await this.test(task.test.test_id);
        await this.#report({ test: result });
      }
    });
  }

  async test(testId: string) {
    const upstream = this.#upstream();
    const result: ProxyTestResult = upstream
      ? await probeProxy(upstream, testId, this.#settings.generation, { targets: this.options.probeTargets, ca: this.options.probeCa, version: this.options.version })
      : { test_id: testId, at: new Date().toISOString(), generation: this.#settings.generation, results: [] };
    this.#lastResult = result;
    this.options.onChange?.();
    return result;
  }

  /** The owner changed the proxy in the Worker App: the password goes to the vault here, the rest to the hub. */
  async setLocal(input: LocalProxyInput) {
    if (input.password !== undefined) this.options.secrets.set(input.password, this.#settings.generation + 1);
    const passwordSet = this.options.secrets.get() !== null;
    if (!this.options.hub.machineProxyReport) throw new Error('This hub does not support the machine proxy');
    await this.options.hub.machineProxyReport({ local_update: { enabled: input.enabled, scheme: input.scheme, host: input.host, port: input.port,
      username: input.username, password_set: passwordSet } });
  }

  async #report(extra: Omit<MachineProxyReport, 'status'>) {
    if (!this.#status || !this.options.hub.machineProxyReport) return;
    try { await this.options.hub.machineProxyReport({ status: this.#status, ...extra }); }
    catch (error) { this.options.log?.('proxy status not reported', { error: String(error) }); }
  }

  async #ensureForwarder(on: boolean) {
    if (on) {
      this.#forwarder ??= new LocalForwarder({ upstream: () => this.#upstream(), hosts: this.hosts, ports: this.options.forwarderPorts, log: this.options.log });
      await this.#forwarder.listen();
    } else if (this.#forwarder) {
      await this.#forwarder.close();
      this.#forwarder = undefined;
    }
  }

  async #apply() {
    const settings = this.#settings;
    const password = this.options.secrets.get();
    let error: MachineProxyStatus['error'] = null;
    let applied = true;
    if (!settings.enabled) {
      this.#plan = null;
      await this.#ensureForwarder(false);
    } else {
      try {
        // The forwarder's port is known only after it listens; the plan asks for it only on that route.
        const needsForwarder = proxyPlan(settings, this.options.mode, password !== null, () => 1).route === 'local_forwarder';
        await this.#ensureForwarder(needsForwarder);
        this.#plan = proxyPlan(settings, this.options.mode, password !== null, () => this.#forwarder!.port);
      } catch (failure) {
        this.#plan = null;
        applied = false;
        error = { code: 'invalid_settings', message: `代理設定無法使用：${failure instanceof Error ? failure.message : String(failure)}` };
      }
      if (settings.username && !password) error = { code: 'proxy_auth_required', message: '代理設定了使用者名稱，但這台機器還沒有密碼。請在網頁的機器頁或這台的 Worker 輸入密碼。' };
    }
    if (this.options.mode === 'own_chrome') {
      const result = await this.#applyToChrome(settings, password?.value ?? null);
      applied = applied && result.applied;
      error = result.error ?? error;
    }
    this.#status = { generation: settings.generation, applied, password_set: password !== null, route: this.#plan?.route ?? null, error };
    this.options.onChange?.();
  }

  async #applyToChrome(settings: MachineProxySettings, password: string | null): Promise<{ applied: boolean; error: MachineProxyStatus['error'] }> {
    const browsers = this.options.bridge?.browsers() ?? [];
    if (!browsers.length) {
      return settings.enabled ? { applied: false, error: { code: 'no_chrome', message: 'Chrome 沒有連上 SmartSell；打開 Chrome 後會自動套用代理。' } } : { applied: true, error: null };
    }
    let error: MachineProxyStatus['error'] = null;
    let applied = true;
    for (const browser of browsers) {
      try {
        if (!settings.enabled || !this.#plan) { await browser.request('proxy.clear', {}); continue; }
        const auth = this.#plan.route === 'pac_auth_provider' && settings.username && password !== null
          ? { host: settings.host, port: settings.port, username: settings.username, password } : null;
        const reply = await browser.request<{ needs_permission?: boolean }>('proxy.apply', { directive: this.#plan.directive, hosts: this.hosts, auth,
          forwarder: this.#plan.route === 'local_forwarder' });
        if (reply.needs_permission) {
          error = { code: 'needs_chrome_permission', message: '代理需要帳號密碼：請在 Chrome 點 SmartSell Worker 擴充功能的圖示，按「允許代理登入」。允許之前 Chrome 會自己問你代理的帳號密碼。' };
        }
      } catch (failure) {
        applied = false;
        const message = failure instanceof Error ? failure.message : String(failure);
        error = /Unknown operation/i.test(message)
          ? { code: 'no_chrome', message: 'SmartSell 擴充功能是舊版，還不會設定代理。請到 chrome://extensions 按 SmartSell Worker 的「重新載入」。' }
          : /NOT_CONTROLLABLE/.test(message)
          ? { code: 'not_controllable', message: '這個 Chrome 的代理設定由公司政策或其他擴充功能控制，SmartSell 無法設定。請改由那個設定處理，或在這台機器關閉 SmartSell 代理。' }
          : { code: 'no_chrome', message: `Chrome 沒有套用代理：${message.slice(0, 200)}` };
      }
    }
    return { applied, error };
  }

  async stop() {
    this.#unsubscribe?.();
    await this.#queue.catch(() => {});
    await this.#ensureForwarder(false);
  }
}
