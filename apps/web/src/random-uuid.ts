// E63: a hub on its Tailscale address is opened over http, which browsers do not treat as a secure context, so
// crypto.randomUUID (used for every Idempotency-Key) is missing there. crypto.getRandomValues works in any context,
// so fill in a standard version-4 UUID from it. Secure contexts keep the browser's own function.
export function randomUuidFrom(getRandomValues: (bytes: Uint8Array) => Uint8Array): `${string}-${string}-${string}-${string}-${string}` {
  const bytes = getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function ensureRandomUuid(target: { crypto?: Crypto } = globalThis) {
  const crypto = target.crypto;
  if (!crypto || typeof crypto.randomUUID === 'function') return;
  Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: () => randomUuidFrom(bytes => crypto.getRandomValues(bytes)) });
}

ensureRandomUuid();
