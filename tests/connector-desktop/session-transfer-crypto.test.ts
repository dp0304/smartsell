// E57 session transfer, the pieces without a hub: the cookie allowlist, the one-time X25519 key signed by the target's
// device key, the source's sealed and signed envelope, and every way a payload must be refused.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import {
  SESSION_COOKIE_DOMAINS, cookieDomainAllowed, sessionHostPatterns, type SessionPayload, type SessionTransferBinding, type TransferCookie,
} from '../../packages/contracts/src/index.ts';
import { allowedCookies, CookieRejected, fromCdpCookie, fromChromeCookie, importableCookies, toCdpCookieParam, toChromeSet } from '../../apps/connector-desktop/src/session-transfer/cookies.ts';
import { devicePublicKey, safetyCode, seal, TargetKey, TransferCryptoError, verifyTargetKey } from '../../apps/connector-desktop/src/session-transfer/crypto.ts';

const device = () => { const { privateKey } = generateKeyPairSync('ed25519'); return { key: privateKey, public: devicePublicKey(privateKey) }; };
const binding: SessionTransferBinding = { workspace_id: 'ws-1', transfer_id: 'tr-1', source_device_id: 'win-a', target_device_id: 'mac-b', provider: 'x',
  expires_at: '2026-11-29T10:10:00.000Z' };
const cookie = (domain: string, name = 'auth_token', extra: Partial<TransferCookie> = {}): TransferCookie => ({
  name, value: `fixture-${name}-value`, domain, host_only: !domain.startsWith('.'), path: '/', secure: true, http_only: true, same_site: 'no_restriction',
  expires: 1_900_000_000, ...extra,
});
const payload = (cookies: TransferCookie[]): SessionPayload => ({ v: 1, transfer_id: binding.transfer_id, provider: 'x', exported_at: '2026-11-29T10:01:00Z', cookies });

test('allowlist: only the platform\'s own domains and their subdomains; look-alikes and other sites never pass', () => {
  assert.deepEqual(SESSION_COOKIE_DOMAINS, { x: ['x.com', 'twitter.com'], tiktok: ['tiktok.com'] });
  for (const ok of ['x.com', '.x.com', 'api.x.com', '.twitter.com', 'mobile.twitter.com', 'X.COM']) assert.equal(cookieDomainAllowed('x', ok), true, ok);
  for (const bad of ['x.com.evil.example', 'evilx.com', 'notx.com', '.com', 'com', 'twimg.com', 'tiktok.com', 'google.com', '', 'x.com/', 'x..com', null, 42]) {
    assert.equal(cookieDomainAllowed('x', bad), false, String(bad));
  }
  for (const ok of ['.tiktok.com', 'www.tiktok.com']) assert.equal(cookieDomainAllowed('tiktok', ok), true, ok);
  for (const bad of ['.tiktokv.com', 'tiktokcdn.com', 'x.com', 'tiktok.com.cn']) assert.equal(cookieDomainAllowed('tiktok', bad), false, bad);
  assert.deepEqual(sessionHostPatterns('x'), ['https://x.com/*', 'https://*.x.com/*', 'https://twitter.com/*', 'https://*.twitter.com/*']);
});

test('export keeps only allowlisted cookies; import refuses the whole payload when one cookie is outside the allowlist', () => {
  const mixed = [cookie('.x.com'), cookie('.twitter.com', 'ct0'), cookie('.google.com', 'SID'), cookie('x.com.evil.example', 'trap'), cookie('api.x.com', 'host', { host_only: true })];
  assert.deepEqual(allowedCookies('x', mixed).map(item => `${item.name}@${item.domain}`), ['auth_token@.x.com', 'ct0@.twitter.com', 'host@api.x.com']);
  assert.throws(() => importableCookies('x', mixed), CookieRejected);
  assert.throws(() => importableCookies('x', [cookie('.x.com', 'bad;name')]), CookieRejected);
  assert.throws(() => importableCookies('x', [cookie('.x.com', 'ok', { value: 'a\nb' })]), CookieRejected);
  assert.throws(() => importableCookies('x', 'nope'), CookieRejected);
  assert.equal(importableCookies('x', [cookie('.x.com')]).length, 1);
});

test('chrome.cookies and CDP map onto the payload cookie and back; partitioned cookies are left out', () => {
  const chrome = fromChromeCookie({ name: 'auth_token', value: 'v', domain: '.x.com', hostOnly: false, path: '/', secure: true, httpOnly: true,
    sameSite: 'no_restriction', session: false, expirationDate: 1_900_000_000.5 });
  assert.deepEqual(chrome, { name: 'auth_token', value: 'v', domain: '.x.com', host_only: false, path: '/', secure: true, http_only: true, same_site: 'no_restriction', expires: 1_900_000_000 });
  assert.deepEqual(toChromeSet(chrome!), { url: 'https://x.com/', name: 'auth_token', value: 'v', path: '/', secure: true, httpOnly: true, sameSite: 'no_restriction',
    domain: '.x.com', expirationDate: 1_900_000_000 });
  assert.equal(fromChromeCookie({ name: 'p', value: 'v', domain: '.x.com', hostOnly: false, path: '/', secure: true, httpOnly: true, sameSite: 'no_restriction',
    session: true, partitionKey: { topLevelSite: 'https://example.com' } }), null);
  const host = fromCdpCookie({ name: 'gt', value: 'v', domain: 'x.com', path: '/i', secure: true, httpOnly: false, session: true, expires: -1, sameSite: 'Lax' });
  assert.deepEqual(host, { name: 'gt', value: 'v', domain: 'x.com', host_only: true, path: '/i', secure: true, http_only: false, same_site: 'lax', expires: null });
  assert.deepEqual(toCdpCookieParam(host!), { name: 'gt', value: 'v', path: '/i', secure: true, httpOnly: false, url: 'https://x.com/i', sameSite: 'Lax' });
  assert.equal(toChromeSet(host!).domain, undefined, 'a host-only cookie is set without a domain');
});

test('sealed to the target\'s one-time key: opens once, only there, only with the source\'s device signature', () => {
  const source = device(), target = device();
  const key = TargetKey.create(binding);
  const signature = key.signature(target.key);
  assert.equal(verifyTargetKey(binding, { public_key: key.publicKey, signature }, target.public), true);
  assert.equal(verifyTargetKey(binding, { public_key: key.publicKey, signature }, source.public), false, 'signed by the target, not the source');
  assert.equal(verifyTargetKey({ ...binding, transfer_id: 'tr-2' }, { public_key: key.publicKey, signature }, target.public), false, 'bound to this transfer');
  const sealed = seal(binding, payload([cookie('.x.com')]), key.publicKey, source.key);
  assert.ok(!JSON.stringify(sealed).includes('fixture-auth_token-value'), 'no cookie value in the envelope');
  const opened = key.open(sealed, source.public);
  assert.equal(opened.cookies[0].value, 'fixture-auth_token-value');
  assert.equal(key.disposed, true);
  assert.throws(() => key.open(sealed, source.public), (error: unknown) => error instanceof TransferCryptoError && error.code === 'DECRYPT_FAILED', 'single use');
});

test('refused: another machine\'s key, a forged or tampered envelope, a different transfer, a different machine pair', () => {
  const source = device(), intruder = device();
  const fresh = (b = binding) => TargetKey.create(b);
  const code = (error: unknown) => error instanceof TransferCryptoError ? error.code : String(error);

  let key = fresh();
  const other = fresh();
  const toOther = seal(binding, payload([cookie('.x.com')]), other.publicKey, source.key);
  assert.throws(() => key.open(toOther, source.public), error => code(error) === 'DECRYPT_FAILED', 'sealed to another key');

  key = fresh();
  const forged = seal(binding, payload([cookie('.x.com')]), key.publicKey, intruder.key);
  assert.throws(() => key.open(forged, source.public), error => code(error) === 'BAD_SEAL', 'not signed by the source (e.g. made by the hub)');

  key = fresh();
  const good = seal(binding, payload([cookie('.x.com')]), key.publicKey, source.key);
  const flipped = { ...good, ciphertext: `${good.ciphertext.slice(0, -2)}${good.ciphertext.endsWith('AA') ? 'AB' : 'AA'}` };
  assert.throws(() => key.open(flipped, source.public), error => code(error) === 'BAD_SEAL', 'tampered ciphertext breaks the signature');

  // Same keys, but the target expects another transfer id or machine pair: the signature and the AEAD data no longer match.
  for (const changed of [{ ...binding, transfer_id: 'tr-9' }, { ...binding, source_device_id: 'other' }, { ...binding, expires_at: '2026-11-29T11:00:00.000Z' }]) {
    const receiver = fresh(changed);
    const sealed = seal(binding, payload([cookie('.x.com')]), receiver.publicKey, source.key);
    assert.throws(() => receiver.open(sealed, source.public), error => ['BAD_SEAL', 'DECRYPT_FAILED'].includes(code(error)), JSON.stringify(changed));
  }
});

test('the safety code is six digits, the same on both machines, and different for another key', () => {
  const key = TargetKey.create(binding);
  const code = safetyCode(binding, key.publicKey);
  assert.match(code, /^\d{3} \d{3}$/);
  assert.equal(safetyCode(binding, key.publicKey), code);
  assert.notEqual(safetyCode(binding, TargetKey.create(binding).publicKey), code);
});
