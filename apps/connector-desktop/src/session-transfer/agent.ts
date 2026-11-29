// E57 session transfer, this machine's side. The hub's poll lists the live transfers this machine is part of; for each:
//
// target (the channel's bound machine)          source (the machine already signed in)
//   1. make sure the cookies can be written       —
//   2. one-time X25519 key, signed by the device  —
//                                                 3. check the target's signature, ask the owner here (account, target
//                                                    machine, domains, safety code), read only the allowlisted cookies,
//                                                    seal them to the target's key and sign the envelope
//   4. take the ciphertext (once), check the source's signature, decrypt, check every cookie against the allowlist,
//      write them, report; the hub then runs the channel's check_login.
//
// Keys and cookies stay in memory and are dropped when the transfer ends; a transfer that disappears from the poll
// (cancelled, expired) is aborted at once, which also closes the owner's prompt.
import type { KeyObject } from 'node:crypto';
import type { SessionPayload, SessionTransferBinding, SessionTransferStep, SessionTransferStepResponse, SessionTransferTask, SessionTransferWaiting, TransferCookie } from '../runtime/contracts.ts';
import { allowedCookies, CookieRejected, cookieDomains, importableCookies } from './cookies.ts';
import { safetyCode, seal, TargetKey, TransferCryptoError, verifyTargetKey } from './crypto.ts';
import { TransferFailure, type CookieStore } from './stores.ts';

/** What the owner is asked on the source machine (the Worker App shows a local dialog). */
export interface TransferPrompt {
  transfer_id: string; provider: SessionTransferTask['provider']; channel_label: string;
  source: string; target: string; domains: string[]; safety_code: string; expires_at: string;
}

export interface TransferAgentOptions {
  workspaceId: string;
  deviceId: string;
  deviceKey: KeyObject;
  hub: { sessionTransferStep?(body: SessionTransferStep): Promise<SessionTransferStepResponse> };
  /** The browser this machine posts with. */
  store(): CookieStore;
  /** Local confirmation on the source machine. Resolves false when the owner declines; the signal closes it. */
  confirm(prompt: TransferPrompt, signal: AbortSignal): Promise<boolean>;
  /** Tells the owner on the target machine that a sign-in is coming, with the same safety code. */
  notify?(message: { title: string; body: string; key: string }): void;
  log?(message: string, detail?: object): void;
}

interface Running { abort: AbortController; key?: TargetKey; done: Promise<void>; status: SessionTransferTask['status'] }

export class TransferAgent {
  readonly #running = new Map<string, Running>();
  /** Transfers this Worker has finished with (it never acts on them again, whatever the hub says). */
  readonly #finished = new Set<string>();
  #latest = new Map<string, SessionTransferTask>();
  #wake = new Map<string, () => void>();
  constructor(private readonly options: TransferAgentOptions) {}

  binding(task: SessionTransferTask): SessionTransferBinding {
    return { workspace_id: this.options.workspaceId, transfer_id: task.transfer_id, source_device_id: task.source.id, target_device_id: task.target.id,
      provider: task.provider, expires_at: task.expires_at };
  }

  /** Called with every poll answer. */
  update(tasks: SessionTransferTask[]) {
    const live = new Set(tasks.map(task => task.transfer_id));
    for (const [id, running] of this.#running) {
      if (!live.has(id)) { running.abort.abort(new Error('ended on the hub')); running.key?.dispose(); }
    }
    this.#latest = new Map(tasks.map(task => [task.transfer_id, task]));
    for (const task of tasks) {
      const running = this.#running.get(task.transfer_id);
      if (running) { running.status = task.status; this.#wake.get(task.transfer_id)?.(); continue; }
      if (this.#finished.has(task.transfer_id)) continue;
      this.#start(task);
    }
  }

  /** Waits until the hub reports one of `statuses` for this transfer (or it ends). */
  #until(task: SessionTransferTask, signal: AbortSignal, statuses: SessionTransferTask['status'][]) {
    return new Promise<SessionTransferTask>((resolve, reject) => {
      const check = () => {
        if (signal.aborted) { cleanup(); reject(signal.reason); return; }
        const latest = this.#latest.get(task.transfer_id);
        if (latest && statuses.includes(latest.status)) { cleanup(); resolve(latest); }
      };
      const cleanup = () => { this.#wake.delete(task.transfer_id); signal.removeEventListener('abort', check); };
      this.#wake.set(task.transfer_id, check);
      signal.addEventListener('abort', check, { once: true });
      check();
    });
  }

  #start(task: SessionTransferTask) {
    const abort = new AbortController();
    const expiry = setTimeout(() => abort.abort(new Error('expired')), Math.max(0, Date.parse(task.expires_at) - Date.now()));
    expiry.unref?.();
    const running: Running = { abort, status: task.status, done: Promise.resolve() };
    this.#running.set(task.transfer_id, running);
    running.done = (task.role === 'target' ? this.#target(task, running) : this.#source(task, running))
      .catch(error => this.#fail(task, error, abort.signal))
      .finally(() => {
        clearTimeout(expiry);
        running.key?.dispose();
        this.#running.delete(task.transfer_id);
        this.#finished.add(task.transfer_id);
      });
  }

  async #step(body: SessionTransferStep) {
    if (!this.options.hub.sessionTransferStep) throw new TransferFailure('WORKER_FAILED', 'This hub does not support session transfer');
    return await this.options.hub.sessionTransferStep(body);
  }

  async #fail(task: SessionTransferTask, error: unknown, signal: AbortSignal) {
    if (signal.aborted) { this.options.log?.('session transfer ended', { transfer_id: task.transfer_id, reason: String(signal.reason?.message ?? signal.reason) }); return; }
    const failure = error instanceof TransferFailure ? error
      : error instanceof TransferCryptoError ? new TransferFailure(error.code === 'BAD_TARGET_KEY' ? 'BAD_TARGET_KEY' : error.code === 'BAD_SEAL' ? 'BAD_SEAL' : 'DECRYPT_FAILED', error.message)
        : error instanceof CookieRejected ? new TransferFailure('COOKIE_REJECTED', error.message)
          : new TransferFailure(task.role === 'target' ? 'IMPORT_FAILED' : 'WORKER_FAILED', error instanceof Error ? error.message : String(error));
    this.options.log?.('session transfer failed', { transfer_id: task.transfer_id, role: task.role, code: failure.code });
    await this.#step({ transfer_id: task.transfer_id, step: 'failed', code: failure.code, message: failure.message.slice(0, 300) })
      .catch(report => this.options.log?.('session transfer failure not reported', { error: String(report) }));
  }

  #waiting(task: SessionTransferTask, waiting: SessionTransferWaiting) {
    return async () => { await this.#step({ transfer_id: task.transfer_id, step: 'waiting', waiting }).catch(() => {}); };
  }

  async #target(task: SessionTransferTask, running: Running) {
    const signal = running.abort.signal;
    if (task.status !== 'awaiting_target') {
      // The one-time key was in memory of a Worker that is gone (restart): this transfer can never be opened here.
      throw new TransferFailure('WORKER_RESTARTED', 'SmartSell Worker 重新啟動過，這次的一次性金鑰已經不在了。');
    }
    const store = this.options.store();
    await store.prepare(task, signal, this.#waiting(task, 'target_chrome'));
    signal.throwIfAborted();
    const binding = this.binding(task);
    const key = TargetKey.create(binding);
    running.key = key;
    await this.#step({ transfer_id: task.transfer_id, step: 'key', public_key: key.publicKey, signature: key.signature(this.options.deviceKey) });
    const code = safetyCode(binding, key.publicKey);
    this.options.notify?.({ title: `等待從 ${task.source.name} 複製 ${task.channel_label} 的登入`,
      body: `請到 ${task.source.name} 的 SmartSell Worker 確認。安全碼：${code}（兩台機器顯示的應該一樣）。`, key: `transfer-${task.transfer_id}-code` });
    await this.#until(task, signal, ['sealed']);
    const fetched = await this.#step({ transfer_id: task.transfer_id, step: 'fetch' });
    if (!fetched.sealed) throw new TransferFailure('PAYLOAD_LOST', 'The hub sent no payload');
    let payload: SessionPayload | undefined = key.open(fetched.sealed, task.source.public_key);
    let cookies: TransferCookie[] = [];
    try {
      cookies = importableCookies(task.provider, payload.cookies);
      payload = undefined;
      if (!cookies.length) throw new TransferFailure('NO_SESSION', 'The payload has no cookies');
      signal.throwIfAborted();
      const written = await store.write(task, cookies, signal);
      await this.#step({ transfer_id: task.transfer_id, step: 'imported', cookies: written, domains: cookieDomains(cookies) });
      this.options.notify?.({ title: `已收到 ${task.channel_label} 的登入`, body: `從 ${task.source.name} 複製過來了，SmartSell 正在檢查平台是否接受。`, key: `transfer-${task.transfer_id}-received` });
    } finally {
      for (const cookie of cookies) cookie.value = '';
      cookies = [];
    }
  }

  async #source(task: SessionTransferTask, running: Running) {
    const signal = running.abort.signal;
    const ready = task.status === 'awaiting_source' ? task : await this.#until(task, signal, ['awaiting_source']);
    if (!ready.target_key || !verifyTargetKey(this.binding(ready), ready.target_key, ready.target.public_key)) {
      throw new TransferFailure('BAD_TARGET_KEY', '目標機器的一次性金鑰沒有它的裝置簽章。');
    }
    const binding = this.binding(ready);
    const prompt: TransferPrompt = {
      transfer_id: ready.transfer_id, provider: ready.provider, channel_label: ready.channel_label, source: ready.source.name, target: ready.target.name,
      domains: ready.domains, safety_code: safetyCode(binding, ready.target_key.public_key), expires_at: ready.expires_at,
    };
    const approved = await this.options.confirm(prompt, signal);
    signal.throwIfAborted();
    if (!approved) { await this.#step({ transfer_id: ready.transfer_id, step: 'declined' }); return; }
    const store = this.options.store();
    let cookies = allowedCookies(ready.provider, await store.read(ready, signal, this.#waiting(ready, 'source_chrome')));
    try {
      signal.throwIfAborted();
      if (!cookies.length) throw new TransferFailure('NO_SESSION', `這台機器的 Chrome 沒有 ${ready.channel_label} 的登入 Cookie。`);
      const payload: SessionPayload = { v: 1, transfer_id: ready.transfer_id, provider: ready.provider, exported_at: new Date().toISOString(), cookies };
      const sealed = seal(binding, payload, ready.target_key.public_key, this.options.deviceKey);
      await this.#step({ transfer_id: ready.transfer_id, step: 'seal', sealed, cookies: cookies.length, domains: cookieDomains(cookies) });
    } finally {
      for (const cookie of cookies) cookie.value = '';
      cookies = [];
    }
  }

  /** Test seam and shutdown: aborts everything and waits. */
  async stop() {
    for (const running of this.#running.values()) { running.abort.abort(new Error('stopped')); running.key?.dispose(); }
    await Promise.all([...this.#running.values()].map(running => running.done.catch(() => {})));
  }

  get active() { return [...this.#running.keys()]; }
}
