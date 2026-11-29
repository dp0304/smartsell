// E57: wakes a machine's machine-tasks long poll when something for it changed (a session transfer step, a proxy setting,
// a password waiting for delivery, a connection test). In memory only, like the remote broker (E50): the poll re-reads
// the records in a new short transaction after it wakes, so a lost wake only costs one poll interval.
import type { MachineTasksRequest } from '@smartsell/contracts';

type Waiter = () => void;
interface Device { waiters: Set<Waiter>; lastPollAt: number; capabilities: MachineTasksRequest['capabilities'] | null }

const key = (workspaceId: string, deviceId: string) => `${workspaceId}:${deviceId}`;

export class MachineSignal {
  readonly #devices = new Map<string, Device>();
  constructor(private readonly now: () => number = Date.now) {}

  #device(workspaceId: string, deviceId: string) {
    const id = key(workspaceId, deviceId);
    let device = this.#devices.get(id);
    if (!device) { device = { waiters: new Set(), lastPollAt: 0, capabilities: null }; this.#devices.set(id, device); }
    return device;
  }

  /** Records a poll (and what that Worker can do). */
  polled(workspaceId: string, deviceId: string, capabilities: MachineTasksRequest['capabilities']) {
    const device = this.#device(workspaceId, deviceId);
    device.lastPollAt = this.now();
    device.capabilities = capabilities;
  }

  /** What the machine's Worker said it can do, when it polled within the last 60 s (a poll waits up to 25 s). */
  capabilities(workspaceId: string, deviceId: string) {
    const device = this.#devices.get(key(workspaceId, deviceId));
    if (!device || (device.waiters.size === 0 && this.now() - device.lastPollAt > 60_000)) return null;
    return device.capabilities;
  }

  wait(workspaceId: string, deviceId: string, waitMs: number, signal?: AbortSignal) {
    const device = this.#device(workspaceId, deviceId);
    return new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        device.waiters.delete(done);
        device.lastPollAt = this.now();
        resolve();
      };
      const timer = setTimeout(done, Math.max(0, Math.min(waitMs, 25_000)));
      timer.unref?.();
      signal?.addEventListener('abort', done, { once: true });
      device.waiters.add(done);
    });
  }

  /**
   * Wakes the machine's poll. Deferred a little so the transaction that made the change has committed before the poll
   * reads again.
   */
  wake(workspaceId: string, deviceId: string) {
    const timer = setTimeout(() => {
      const device = this.#devices.get(key(workspaceId, deviceId));
      for (const waiter of [...device?.waiters ?? []]) waiter();
    }, 20);
    timer.unref?.();
  }
}

let shared: MachineSignal | undefined;
export function machineSignal() { return (shared ??= new MachineSignal()); }
export function setMachineSignalForTests(signal: MachineSignal | undefined) { shared = signal; }
