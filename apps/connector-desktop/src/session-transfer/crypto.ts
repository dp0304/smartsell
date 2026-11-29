// E57 session transfer, the cryptography. The target Worker makes a one-time X25519 key for one transfer and signs it
// with its device key (Ed25519); the source Worker checks that signature, derives an AES-256-GCM key from a fresh X25519
// exchange (HKDF-SHA256, salt = transfer id) and seals the cookies with additional data that names the workspace, the
// transfer, both machines, the platform and the expiry. The source signs the sealed envelope with its own device key so
// the target only accepts ciphertext made by the source machine. Nothing here writes to disk; private keys stay in memory
// and are dropped after one use.
import {
  createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync,
  randomBytes, sign, verify, type KeyObject,
} from 'node:crypto';
import {
  SESSION_TRANSFER_ALG, SESSION_TRANSFER_MAX_SEALED_BYTES, sealedDigestInput, transferKdfInfo, transferKeyStatement, transferPayloadAad,
  transferSealStatement, type SealedSession, type SessionPayload, type SessionTransferBinding,
} from '../runtime/contracts.ts';

export class TransferCryptoError extends Error {
  constructor(readonly code: 'BAD_TARGET_KEY' | 'BAD_SEAL' | 'DECRYPT_FAILED' | 'PAYLOAD_INVALID', message: string) { super(message); this.name = 'TransferCryptoError'; }
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
const unb64 = (value: string) => Buffer.from(value, 'base64url');
const spki = (key: KeyObject) => b64(key.export({ format: 'der', type: 'spki' }));
const x25519Public = (value: string) => {
  const key = createPublicKey({ key: unb64(value), format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'x25519') throw new TransferCryptoError('BAD_TARGET_KEY', 'Not an X25519 key');
  return key;
};
const ed25519Public = (value: string) => {
  const key = createPublicKey({ key: unb64(value), format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'ed25519') throw new TransferCryptoError('BAD_TARGET_KEY', 'Not an Ed25519 device key');
  return key;
};

/** 「123 456」: six digits from the signed key statement, shown on both machines so the owner can compare them. */
export function safetyCode(binding: SessionTransferBinding, targetPublicKey: string) {
  const digest = createHash('sha256').update(transferKeyStatement(binding, targetPublicKey)).digest();
  const number = digest.readUInt32BE(0) % 1_000_000;
  const text = String(number).padStart(6, '0');
  return `${text.slice(0, 3)} ${text.slice(3)}`;
}

/** The target's one-time key for one transfer. Keep the object in memory only; call dispose() when done. */
export class TargetKey {
  readonly publicKey: string;
  #privateKey: KeyObject | null;
  private constructor(privateKey: KeyObject, publicKey: KeyObject, readonly binding: SessionTransferBinding) {
    this.#privateKey = privateKey;
    this.publicKey = spki(publicKey);
  }

  static create(binding: SessionTransferBinding) {
    const { privateKey, publicKey } = generateKeyPairSync('x25519');
    return new TargetKey(privateKey, publicKey, binding);
  }

  /** Signs "this key is mine, for this transfer" with the target's device key. */
  signature(deviceKey: KeyObject) { return b64(sign(null, Buffer.from(transferKeyStatement(this.binding, this.publicKey)), deviceKey)); }

  get disposed() { return this.#privateKey === null; }
  dispose() { this.#privateKey = null; }

  /**
   * Checks the source's device signature, decrypts and parses the payload. Single use: the key is disposed whatever the
   * outcome, so the same ciphertext (or another one) cannot be opened again.
   */
  open(sealed: SealedSession, sourceDevicePublicKey: string): SessionPayload {
    const privateKey = this.#privateKey;
    this.dispose();
    if (!privateKey) throw new TransferCryptoError('DECRYPT_FAILED', 'This transfer key was already used');
    if (!sealed || sealed.v !== 1 || sealed.alg !== SESSION_TRANSFER_ALG) throw new TransferCryptoError('BAD_SEAL', 'Unknown payload format');
    for (const field of ['source_public_key', 'iv', 'ciphertext', 'tag', 'signature'] as const) {
      if (typeof sealed[field] !== 'string' || !/^[A-Za-z0-9_-]+$/.test(sealed[field])) throw new TransferCryptoError('BAD_SEAL', `Invalid ${field}`);
    }
    if (sealed.ciphertext.length > SESSION_TRANSFER_MAX_SEALED_BYTES * 2) throw new TransferCryptoError('BAD_SEAL', 'Payload too large');
    const digest = createHash('sha256').update(sealedDigestInput(sealed)).digest('hex');
    const statement = Buffer.from(transferSealStatement(this.binding, digest));
    let sourceKey: KeyObject;
    try { sourceKey = ed25519Public(sourceDevicePublicKey); } catch { throw new TransferCryptoError('BAD_SEAL', 'Unknown source device key'); }
    if (!verify(null, statement, sourceKey, unb64(sealed.signature))) throw new TransferCryptoError('BAD_SEAL', 'The payload was not signed by the source machine');
    let plain: Buffer | undefined;
    try {
      const shared = diffieHellman({ privateKey, publicKey: x25519Public(sealed.source_public_key) });
      const key = Buffer.from(hkdfSync('sha256', shared, Buffer.from(this.binding.transfer_id), transferKdfInfo(sealed.source_public_key, this.publicKey), 32));
      shared.fill(0);
      const decipher = createDecipheriv('aes-256-gcm', key, unb64(sealed.iv));
      decipher.setAAD(Buffer.from(transferPayloadAad(this.binding)));
      decipher.setAuthTag(unb64(sealed.tag));
      plain = Buffer.concat([decipher.update(unb64(sealed.ciphertext)), decipher.final()]);
      key.fill(0);
    } catch (error) {
      if (error instanceof TransferCryptoError) throw error;
      throw new TransferCryptoError('DECRYPT_FAILED', 'The payload could not be decrypted for this machine');
    }
    try {
      const payload = JSON.parse(plain.toString('utf8')) as SessionPayload;
      if (!payload || payload.v !== 1 || payload.transfer_id !== this.binding.transfer_id || payload.provider !== this.binding.provider || !Array.isArray(payload.cookies)) {
        throw new TransferCryptoError('PAYLOAD_INVALID', 'The payload is not for this transfer');
      }
      return payload;
    } catch (error) {
      if (error instanceof TransferCryptoError) throw error;
      throw new TransferCryptoError('PAYLOAD_INVALID', 'The payload is not valid JSON');
    } finally { plain.fill(0); }
  }
}

/** The source side: checks the target's key and seals the payload for it. */
export function verifyTargetKey(binding: SessionTransferBinding, targetKey: { public_key: string; signature: string }, targetDevicePublicKey: string) {
  try {
    x25519Public(targetKey.public_key);
    return verify(null, Buffer.from(transferKeyStatement(binding, targetKey.public_key)), ed25519Public(targetDevicePublicKey), unb64(targetKey.signature));
  } catch { return false; }
}

export function seal(binding: SessionTransferBinding, payload: SessionPayload, targetPublicKey: string, sourceDeviceKey: KeyObject): SealedSession {
  const { privateKey, publicKey } = generateKeyPairSync('x25519');
  const sourcePublicKey = spki(publicKey);
  const shared = diffieHellman({ privateKey, publicKey: x25519Public(targetPublicKey) });
  const key = Buffer.from(hkdfSync('sha256', shared, Buffer.from(binding.transfer_id), transferKdfInfo(sourcePublicKey, targetPublicKey), 32));
  shared.fill(0);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(transferPayloadAad(binding)));
  const plain = Buffer.from(JSON.stringify(payload), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  plain.fill(0);
  key.fill(0);
  const sealed = { v: 1 as const, alg: SESSION_TRANSFER_ALG, source_public_key: sourcePublicKey, iv: b64(iv), ciphertext: b64(ciphertext), tag: b64(cipher.getAuthTag()) };
  if (sealed.ciphertext.length > SESSION_TRANSFER_MAX_SEALED_BYTES) throw new TransferCryptoError('PAYLOAD_INVALID', 'Too many cookies to transfer');
  const digest = createHash('sha256').update(sealedDigestInput(sealed)).digest('hex');
  return { ...sealed, signature: b64(sign(null, Buffer.from(transferSealStatement(binding, digest)), sourceDeviceKey)) };
}

/** The device public key (SPKI, base64url) of an Ed25519 private key, as the hub stores it. */
export function devicePublicKey(privateKey: KeyObject | string) {
  const key = typeof privateKey === 'string' ? createPrivateKey(privateKey) : privateKey;
  return spki(createPublicKey(key));
}
