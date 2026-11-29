// E57 session transfer: the hub's only copy of a sealed payload, in memory, until the target takes it (once) or the transfer
// ends. The hub never holds a key that opens it: it is AES-256-GCM under a key only the target Worker can derive. It is not
// written to the database, a log or a backup; a hub restart loses it and the owner starts again.
import type { SealedSession } from '@smartsell/contracts';

interface Entry { sealed: SealedSession; expiresAt: number }

export class SealedRelay {
  readonly #entries = new Map<string, Entry>();
  constructor(private readonly now: () => number = Date.now) {}

  #sweep() { for (const [id, entry] of this.#entries) if (entry.expiresAt <= this.now()) this.#entries.delete(id); }

  put(transferId: string, sealed: SealedSession, expiresAt: number) {
    this.#sweep();
    if (this.#entries.has(transferId)) return false;
    this.#entries.set(transferId, { sealed, expiresAt });
    return true;
  }

  /** Hands the payload over once; a second take gets nothing. */
  take(transferId: string) {
    this.#sweep();
    const entry = this.#entries.get(transferId);
    this.#entries.delete(transferId);
    return entry?.sealed;
  }

  has(transferId: string) { this.#sweep(); return this.#entries.has(transferId); }
  drop(transferId: string) { this.#entries.delete(transferId); }
  /** Test seam: what the hub holds (ciphertext only). */
  entries() { this.#sweep(); return [...this.#entries.entries()].map(([id, entry]) => ({ id, sealed: entry.sealed })); }
}

let shared: SealedRelay | undefined;
export function sealedRelay() { return (shared ??= new SealedRelay()); }
export function setSealedRelayForTests(relay: SealedRelay | undefined) { shared = relay; }
