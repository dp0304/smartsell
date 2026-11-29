// E57: the Worker's machine-tasks long poll. The hub answers at once when something changed since the token we hold, and
// otherwise after up to 25 s; the answer goes to the session transfer agent and the proxy manager.
import type { MachineTasksRequest, MachineTasksResponse } from '../runtime/contracts.ts';

export interface MachineTasksPollerOptions {
  hub: { machineTasksNext?(body: MachineTasksRequest, signal?: AbortSignal): Promise<MachineTasksResponse> };
  capabilities(): MachineTasksRequest['capabilities'];
  onTasks(tasks: MachineTasksResponse): void | Promise<void>;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  log?(message: string, detail?: object): void;
}

export class MachineTasksPoller {
  #abort = new AbortController();
  #running?: Promise<void>;
  #token: string | null = null;
  constructor(private readonly options: MachineTasksPollerOptions) {}

  start() {
    if (this.#running || !this.options.hub.machineTasksNext) return;
    this.#abort = new AbortController();
    this.#running = this.#loop(this.#abort.signal).finally(() => { this.#running = undefined; });
  }

  async stop() {
    this.#abort.abort();
    await this.#running?.catch(() => {});
  }

  async #loop(signal: AbortSignal) {
    let failures = 0;
    while (!signal.aborted) {
      try {
        const reply = await this.options.hub.machineTasksNext!({ wait_ms: 25_000, known: this.#token, capabilities: this.options.capabilities() }, signal);
        failures = 0;
        if (signal.aborted) break;
        this.#token = reply.token;
        await this.options.onTasks(reply);
      } catch (error) {
        if (signal.aborted) break;
        failures++;
        const status = error && typeof error === 'object' && 'status' in error ? (error as { status: unknown }).status : null;
        // A hub from before E57 (no route): check back rarely.
        if (status === 404) { await this.options.sleep(10 * 60_000, signal).catch(() => {}); continue; }
        if (failures === 1 || failures % 10 === 0) this.options.log?.('machine tasks poll failed', { error: error instanceof Error ? error.message : String(error) });
        await this.options.sleep(Math.min(60_000, 2000 * 2 ** Math.min(failures, 5)), signal).catch(() => {});
      }
    }
  }
}
