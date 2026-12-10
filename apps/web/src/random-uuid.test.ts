import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ensureRandomUuid, randomUuidFrom } from './random-uuid';

test('E63 pages opened over http (no secure context) still get crypto.randomUUID for Idempotency-Key', () => {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  assert.match(randomUuidFrom(bytes => bytes.fill(255)), uuid);
  assert.match(randomUuidFrom(bytes => bytes.fill(0)), uuid);
  const insecure = { getRandomValues: (bytes: Uint8Array) => globalThis.crypto.getRandomValues(bytes) } as unknown as Crypto;
  ensureRandomUuid({ crypto: insecure });
  const first = insecure.randomUUID(), second = insecure.randomUUID();
  assert.match(first, uuid);
  assert.notEqual(first, second);
  // A secure context keeps the browser's own function.
  const own = () => '00000000-0000-4000-8000-000000000000' as const;
  const secure = { randomUUID: own, getRandomValues: insecure.getRandomValues } as unknown as Crypto;
  ensureRandomUuid({ crypto: secure });
  assert.equal(secure.randomUUID, own);
});
