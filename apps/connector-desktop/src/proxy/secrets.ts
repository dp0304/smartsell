// E57 machine proxy: the proxy password lives only here, in the Worker's vault — encrypted with the operating system's
// secure storage (Electron safeStorage: Keychain on macOS, DPAPI on Windows), like the pairing key (vault.ts). It is never
// sent to the hub; in own-Chrome mode it is handed to the extension in memory (chrome.storage.session) for Chrome's 407s.
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

export interface SecretStore {
  get(): { generation: number; value: string } | null;
  set(value: string | null, generation: number): void;
}

type SafeStorage = { isEncryptionAvailable(): boolean; encryptString(value: string): Buffer; decryptString(value: Buffer): string };

export function proxySecretFile(path: string, safe: SafeStorage): SecretStore {
  return {
    get() {
      let bytes: Buffer;
      try { bytes = readFileSync(path); } catch { return null; }
      if (!safe.isEncryptionAvailable() || bytes.length > 4096) return null;
      try {
        const row = JSON.parse(safe.decryptString(bytes)) as { generation?: unknown; value?: unknown };
        return typeof row.value === 'string' && typeof row.generation === 'number' ? { generation: row.generation, value: row.value } : null;
      } catch { return null; }
    },
    set(value, generation) {
      if (value === null) { rmSync(path, { force: true }); return; }
      if (!safe.isEncryptionAvailable()) throw new Error('系統安全儲存目前無法使用，代理密碼沒有存下來。');
      const temp = `${path}.part`;
      writeFileSync(temp, safe.encryptString(JSON.stringify({ generation, value })), { mode: 0o600 });
      try { renameSync(temp, path); } finally { rmSync(temp, { force: true }); }
    },
  };
}

/** Headless runner and tests: memory only (nothing on disk). */
export function memorySecrets(): SecretStore {
  let stored: { generation: number; value: string } | null = null;
  return { get: () => stored, set(value, generation) { stored = value === null ? null : { generation, value }; } };
}
